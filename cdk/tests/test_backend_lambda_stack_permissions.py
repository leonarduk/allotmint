from __future__ import annotations

import ast
import os
from pathlib import Path

import pytest
from aws_cdk import App
from aws_cdk import aws_lambda as _lambda
from aws_cdk import aws_s3 as s3
from aws_cdk.assertions import Template

# sys.path setup for this file's `stacks...` import (needs cdk/ on the path,
# not the repo root) lives in cdk/tests/conftest.py (#4929).
CDK_DIR = Path(__file__).resolve().parents[1]

from stacks._paths import resolve_app_root
from stacks.backend_lambda_stack import (
    ALERTS_HISTORY_KEY,
    METADATA_PREFIX,
    WRITABLE_ACCOUNTS_PREFIX,
    BackendLambdaStack,
)


def _backend_common_dir() -> Path:
    backend_common = resolve_app_root() / "backend" / "common"
    if not backend_common.is_dir():
        pytest.skip(
            "backend/common is unavailable; set ALLOTMINT_APP_ROOT to the application checkout"
        )
    return backend_common


BACKEND_LIST_PREFIXES = (
    "accounts",
    "alerts",
    "instruments",
    # nav/navs.csv: missing-vs-denied for backend/common/nav.py::load_nav_csv_s3.
    "nav",
    "prices",
    "queries",
    "timeseries/meta",
    "transactions",
    # Trend-watch reports, state and mutes (#10476).
    "trend_watch",
    # Saved watchlists (#10713): missing-vs-denied for backend/common/watchlists.py.
    "watchlists",
    # Investment plans and decision journals (#11159): owner listing and
    # missing-vs-denied for backend/common/owner_documents.py.
    "plans",
    "decision_journal",
    # Contribution schedules (#10495): missing-vs-denied for OwnerDocumentStore.read.
    "contribution_schedules",
    # Goals (#11292, #11299): missing-vs-denied for load_existing in goals.py.
    "goals",
    # Last-visit records (#11195): missing-vs-denied for backend/common/last_visit.py.
    "last_visit",
    # Per-owner digest settings (#10502): missing-vs-denied for
    # backend/bots/digest_settings.py:save_settings (load_existing).
    "bots",
    # Stored retirement verdicts (#12079): missing-vs-denied for
    # backend/common/plan_verdict.py:save_snapshot (load_existing).
    "plan_verdicts",
    # Writable per-owner account documents (manual holdings / transactions);
    # separate from the read-only accounts/ demo prefix (issue #4275).
    WRITABLE_ACCOUNTS_PREFIX,
    # Root/empty prefix: the Data Explorer's root tree view calls
    # list_objects_v2(Prefix="", Delimiter="/"), which needs an explicit ""
    # entry in the StringLike condition (umbrella issue #6109; #6110).
    "",
)
# accounts/ is required because refresh_prices() → list_all_unique_tickers() →
# list_portfolios() → S3DataProvider.list_plots() calls list_objects_v2 on that prefix.
# alerts/ lets refresh_universe() → price_triggers.watched_tickers() tell a missing
# alerts/price_triggers.json (404) from denied access (403) (#8805).
PRICE_REFRESH_LIST_PREFIXES = ("accounts", WRITABLE_ACCOUNTS_PREFIX, "alerts", "prices")
# trading_agent discovers owners/tickers via list_all_unique_tickers() and
# list_portfolios() → S3DataProvider.list_plots() on accounts/ (#8914).
TRADING_AGENT_LIST_PREFIXES = ("accounts", WRITABLE_ACCOUNTS_PREFIX, "prices")
# trend_watch: owner discovery (accounts/), benchmark metadata (instruments/),
# prices, and its own documents (backend/trend_watch/storage.py, #10476).
TREND_WATCH_LIST_PREFIXES = ("accounts", WRITABLE_ACCOUNTS_PREFIX, "instruments", "prices", "trend_watch")
# dividend_refresh only touches AccountsStore (writable-accounts/); unlike
# price_refresh it never calls list_portfolios(), so it needs no accounts/
# list grant. See backend/common/dividends.py::refresh_dividends() (#2750).
DIVIDEND_REFRESH_LIST_PREFIXES = (WRITABLE_ACCOUNTS_PREFIX,)
# bots_digest: owner discovery (accounts/) plus run records, digest settings
# and saved digests under bots/ (backend/lambda_api/bots_digest.py, #10501).
BOTS_DIGEST_LIST_PREFIXES = ("accounts", WRITABLE_ACCOUNTS_PREFIX, "bots")
# decision_journal: owner listing on plans/ and decision_journal/
# (OwnerDocumentStore.owners), missing-vs-denied for load_journal, and the
# writable transactions store (S3AccountsStore.iter_transaction_documents) (#10525).
DECISION_JOURNAL_LIST_PREFIXES = ("plans", "decision_journal", WRITABLE_ACCOUNTS_PREFIX)
# retirement_readiness: owners from plans/, portfolios and the price snapshot
# like trading_agent (backend/retirement/bot.py, #10510).
RETIREMENT_READINESS_LIST_PREFIXES = ("accounts", WRITABLE_ACCOUNTS_PREFIX, "prices", "plans")
# allowance_guardian: owner discovery (S3DataProvider.list_plots on accounts/),
# missing-vs-denied for a never-saved schedule, and the writable transactions
# store (S3AccountsStore.iter_transaction_documents) (#10495).
ALLOWANCE_GUARDIAN_LIST_PREFIXES = ("accounts", "contribution_schedules", WRITABLE_ACCOUNTS_PREFIX)


def _stack_template() -> dict:
    os.environ.setdefault("JWT_SECRET", "test-secret")
    os.environ.setdefault("GOOGLE_CLIENT_ID", "test-client-id")
    app = App(
        context={
            "data_bucket": "unit-test-data-bucket",
            "app_env": "aws",
        }
    )
    stack = BackendLambdaStack(app, "BackendLambdaStackTest")
    return Template.from_stack(stack).to_json()


def _role_logical_id_for_lambda(template: dict, lambda_fragment: str) -> str:
    resources = template["Resources"]
    for logical_id, resource in resources.items():
        if resource.get("Type") != "AWS::Lambda::Function":
            continue
        if lambda_fragment not in logical_id:
            continue
        role = resource.get("Properties", {}).get("Role", {})
        get_att = role.get("Fn::GetAtt")
        if isinstance(get_att, list) and get_att:
            return get_att[0]
    raise AssertionError(f"Unable to find role for lambda fragment '{lambda_fragment}'")


def _s3_actions_for_role(template: dict, role_logical_id: str) -> set[str]:
    """Return only s3:* actions from inline policies attached to role_logical_id.

    Deliberately excludes AWS-managed policies (they have no Roles[] in template)
    and non-S3 actions, to avoid false positives from AWSLambdaBasicExecutionRole
    or future managed policies. Wildcards (s3:*) are detected and surfaced explicitly.
    """
    actions: set[str] = set()
    resources = template["Resources"]
    for resource in resources.values():
        if resource.get("Type") != "AWS::IAM::Policy":
            continue
        roles = resource.get("Properties", {}).get("Roles", [])
        role_refs = {
            role["Ref"]
            for role in roles
            if isinstance(role, dict) and isinstance(role.get("Ref"), str)
        }
        if role_logical_id not in role_refs:
            continue

        policy_doc = resource.get("Properties", {}).get("PolicyDocument", {})
        for statement in policy_doc.get("Statement", []):
            action = statement.get("Action", [])
            if isinstance(action, str):
                action = [action]
            for a in action:
                if a.startswith("s3:") or a == "*":
                    actions.add(a)

    return actions


def _resources_for_s3_action(template: dict, role_logical_id: str, target_action: str) -> list[str]:
    """Return all resource ARNs from statements that grant target_action to role_logical_id.

    CDK may produce the resource as a plain string or as a CloudFormation intrinsic
    (e.g. {"Fn::Join": [...]}). Plain strings are returned as-is; intrinsics are
    returned as their str() repr so callers can assert their structure if needed.
    """
    found: list[str] = []
    resources = template["Resources"]
    for resource in resources.values():
        if resource.get("Type") != "AWS::IAM::Policy":
            continue
        roles = resource.get("Properties", {}).get("Roles", [])
        role_refs = {
            r["Ref"] for r in roles if isinstance(r, dict) and isinstance(r.get("Ref"), str)
        }
        if role_logical_id not in role_refs:
            continue

        policy_doc = resource.get("Properties", {}).get("PolicyDocument", {})
        for statement in policy_doc.get("Statement", []):
            actions = statement.get("Action", [])
            if isinstance(actions, str):
                actions = [actions]
            if target_action not in actions:
                continue
            stmt_resources = statement.get("Resource", [])
            if isinstance(stmt_resources, (str, dict)):
                stmt_resources = [stmt_resources]
            for r in stmt_resources:
                found.append(r if isinstance(r, str) else str(r))

    return found


def _conditions_for_s3_action(
    template: dict, role_logical_id: str, target_action: str
) -> list[dict]:
    """Return IAM Condition objects for statements granting target_action."""
    found: list[dict] = []
    resources = template["Resources"]
    for resource in resources.values():
        if resource.get("Type") != "AWS::IAM::Policy":
            continue
        roles = resource.get("Properties", {}).get("Roles", [])
        role_refs = {
            r["Ref"] for r in roles if isinstance(r, dict) and isinstance(r.get("Ref"), str)
        }
        if role_logical_id not in role_refs:
            continue

        policy_doc = resource.get("Properties", {}).get("PolicyDocument", {})
        for statement in policy_doc.get("Statement", []):
            actions = statement.get("Action", [])
            if isinstance(actions, str):
                actions = [actions]
            if target_action not in actions:
                continue
            condition = statement.get("Condition")
            if isinstance(condition, dict):
                found.append(condition)

    return found


def _is_alerts_history_object(resource: str) -> bool:
    """True when ``resource`` is exactly the alerts history object ARN (#10831).

    ``arn_for_objects(key)`` renders as ``Fn::Join`` ending in ``'/<key>'``;
    matching the closing quote rules out a wildcard or a longer key.
    """
    return resource.endswith(f"'/{ALERTS_HISTORY_KEY}']]}}")


def _expected_prefix_condition(prefixes: tuple[str, ...]) -> dict:
    """Build the expected StringLike s3:prefix condition value for `prefixes`.

    Mirrors _grant_bucket_access's ordering exactly: a literal "" entry
    (root-level ListBucket, issue #6110) is emitted first as a bare "" —
    never with a "/*" suffix — followed by each remaining prefix's
    `prefix`/`prefix/*` pair in tuple order.
    """
    expected_prefix_entries: list[str] = []
    if "" in prefixes:
        expected_prefix_entries.append("")
    for prefix in prefixes:
        if prefix == "":
            continue
        expected_prefix_entries.extend([prefix, f"{prefix}/*"])
    return {"StringLike": {"s3:prefix": expected_prefix_entries}}


# Maximum allowed S3 action sets per Lambda role (upper bounds for least-privilege enforcement).
# Audit evidence:
#   BackendLambda      — full API; reads, writes, and lists portfolio/price data.
#   PriceRefreshLambda — calls list_all_unique_tickers() → list_portfolios() →
#                        S3DataProvider.list_plots() which calls list_objects_v2 on accounts/.
#                        Also calls _rolling_cache() → _save_parquet() writing parquet to S3
#                        and may need to list the timeseries/ prefix via pyarrow.
#   TradingAgentLambda — calls load_prices_for_tickers() → load_meta_timeseries_range() which
#                        reads parquet from S3 by known key. Its only writes are its own
#                        run record under bots/ (backend/bots/runs.py, #10477) and the
#                        alerts history object (send_trade_alert → publish_alert, #10831).
#                        Lists accounts/ via list_all_unique_tickers()/list_portfolios() (#8914).
#                        Pyarrow may list the timeseries/ prefix before reading cached files.
#   BackendLambda also deletes saved chat history, on chat/* only (#8870; see
#   test_backend_lambda_can_delete_only_chat_history).
BACKEND_MAX_S3 = {"s3:GetObject", "s3:HeadObject", "s3:PutObject", "s3:ListBucket", "s3:DeleteObject"}
REFRESH_MAX_S3 = {"s3:GetObject", "s3:HeadObject", "s3:PutObject", "s3:ListBucket"}
TRADING_MAX_S3 = {"s3:GetObject", "s3:HeadObject", "s3:ListBucket", "s3:PutObject"}


def test_s3_permissions_are_scoped_per_lambda() -> None:
    """Assert minimum and maximum S3 action sets per Lambda role."""
    template = _stack_template()

    backend_role = _role_logical_id_for_lambda(template, "BackendLambda")
    refresh_role = _role_logical_id_for_lambda(template, "PriceRefreshLambda")
    trading_role = _role_logical_id_for_lambda(template, "TradingAgentLambda")

    backend_actions = _s3_actions_for_role(template, backend_role)
    refresh_actions = _s3_actions_for_role(template, refresh_role)
    trading_actions = _s3_actions_for_role(template, trading_role)

    # Minimum: required actions must be present
    assert {"s3:GetObject", "s3:PutObject", "s3:ListBucket"}.issubset(
        backend_actions
    ), f"BackendLambda missing required S3 actions: {backend_actions}"
    assert {"s3:GetObject", "s3:PutObject", "s3:ListBucket"}.issubset(
        refresh_actions
    ), f"PriceRefreshLambda missing required S3 actions: {refresh_actions}"
    assert {"s3:GetObject", "s3:ListBucket"}.issubset(
        trading_actions
    ), f"TradingAgentLambda missing required S3 actions: {trading_actions}"

    # Maximum: no role may have S3 actions beyond its audited set (prevents privilege creep)
    assert (
        backend_actions <= BACKEND_MAX_S3
    ), f"BackendLambda has unexpected S3 actions: {backend_actions - BACKEND_MAX_S3}"
    assert (
        refresh_actions <= REFRESH_MAX_S3
    ), f"PriceRefreshLambda has unexpected S3 actions: {refresh_actions - REFRESH_MAX_S3}"
    assert (
        trading_actions <= TRADING_MAX_S3
    ), f"TradingAgentLambda has unexpected S3 actions: {trading_actions - TRADING_MAX_S3}"

    # Explicit absence checks (belt-and-suspenders on top of upper-bound)
    trading_put = _resources_for_s3_action(template, trading_role, "s3:PutObject")
    assert len(trading_put) == 2 and all(
        "/bots/*" in str(resource) or _is_alerts_history_object(str(resource))
        for resource in trading_put
    ), (
        "TradingAgentLambda s3:PutObject must be limited to its bots/ run records "
        f"and the alerts history object, got {trading_put}"
    )
    assert any(_is_alerts_history_object(str(resource)) for resource in trading_put)
    assert "s3:ListBucket" not in refresh_actions or all(
        _conditions_for_s3_action(template, refresh_role, "s3:ListBucket")
    ), "PriceRefreshLambda s3:ListBucket must always be conditioned (no unrestricted list)"

    # s3:ListBucket must be scoped to the bucket ARN (no trailing /*), not the object ARN.
    # Granting ListBucket on /* is both functionally wrong (IAM ignores it) and overly broad.
    list_bucket_resources = _resources_for_s3_action(template, backend_role, "s3:ListBucket")
    assert list_bucket_resources, "BackendLambda has s3:ListBucket but no associated resource ARN"
    for arn in list_bucket_resources:
        assert not arn.endswith("/*"), (
            f"BackendLambda s3:ListBucket is scoped to an object ARN ({arn}); "
            "it must be scoped to the bucket ARN only (no trailing /*)"
        )

    list_bucket_conditions = _conditions_for_s3_action(template, backend_role, "s3:ListBucket")
    assert list_bucket_conditions, "BackendLambda has s3:ListBucket but no associated IAM Condition"
    assert (
        _expected_prefix_condition(BACKEND_LIST_PREFIXES) in list_bucket_conditions
    ), "BackendLambda s3:ListBucket must be conditioned to all audited backend list prefixes"

    refresh_conditions = _conditions_for_s3_action(template, refresh_role, "s3:ListBucket")
    assert (
        _expected_prefix_condition(PRICE_REFRESH_LIST_PREFIXES) in refresh_conditions
    ), "PriceRefreshLambda s3:ListBucket must be conditioned to the accounts/, alerts/ and prices/ prefixes"

    trading_conditions = _conditions_for_s3_action(template, trading_role, "s3:ListBucket")
    assert (
        _expected_prefix_condition(TRADING_AGENT_LIST_PREFIXES) in trading_conditions
    ), "TradingAgentLambda s3:ListBucket must be conditioned to the accounts/ and prices/ prefixes"


# DividendRefreshLambda reads/writes writable-accounts/ only (issue #2750).
# Audit evidence: dividend_refresh.lambda_handler → refresh_dividends() →
# S3AccountsStore.iter_transaction_documents()/read_document()/edit_document()/
# rebuild_portfolio(), all scoped to WRITABLE_ACCOUNTS_PREFIX
# (backend/common/dividends.py). It never calls list_portfolios(), so unlike
# PriceRefreshLambda it needs no ListBucket on accounts/.
DIVIDEND_REFRESH_MAX_S3 = {"s3:GetObject", "s3:HeadObject", "s3:PutObject", "s3:ListBucket"}


def test_dividend_refresh_lambda_has_scoped_s3_permissions() -> None:
    """Assert minimum and maximum S3 action sets for DividendRefreshLambda's role."""
    template = _stack_template()

    dividend_role = _role_logical_id_for_lambda(template, "DividendRefreshLambda")
    dividend_actions = _s3_actions_for_role(template, dividend_role)

    assert {"s3:GetObject", "s3:PutObject", "s3:ListBucket"}.issubset(
        dividend_actions
    ), f"DividendRefreshLambda missing required S3 actions: {dividend_actions}"
    assert (
        dividend_actions <= DIVIDEND_REFRESH_MAX_S3
    ), f"DividendRefreshLambda has unexpected S3 actions: {dividend_actions - DIVIDEND_REFRESH_MAX_S3}"

    list_bucket_resources = _resources_for_s3_action(template, dividend_role, "s3:ListBucket")
    assert (
        list_bucket_resources
    ), "DividendRefreshLambda has s3:ListBucket but no associated resource ARN"
    for arn in list_bucket_resources:
        assert not arn.endswith("/*"), (
            f"DividendRefreshLambda s3:ListBucket is scoped to an object ARN ({arn}); "
            "it must be scoped to the bucket ARN only (no trailing /*)"
        )

    dividend_conditions = _conditions_for_s3_action(template, dividend_role, "s3:ListBucket")
    assert (
        _expected_prefix_condition(DIVIDEND_REFRESH_LIST_PREFIXES) in dividend_conditions
    ), "DividendRefreshLambda s3:ListBucket must be conditioned to the writable-accounts/ prefix only"


def test_all_lambdas_have_scoped_timeseries_cache_permissions() -> None:
    template = _stack_template()
    expected_condition = {"StringLike": {"s3:prefix": ["timeseries", "timeseries/*"]}}

    # All three Lambdas must be able to read, head, and list the timeseries/ prefix
    for fragment in ("BackendLambda", "PriceRefreshLambda", "TradingAgentLambda"):
        role = _role_logical_id_for_lambda(template, fragment)
        for action in ("s3:GetObject", "s3:HeadObject"):
            resources = _resources_for_s3_action(template, role, action)
            assert any(
                "timeseries/*" in resource for resource in resources
            ), f"{fragment} missing {action} on the timeseries/* object prefix"

        conditions = _conditions_for_s3_action(template, role, "s3:ListBucket")
        assert (
            expected_condition in conditions
        ), f"{fragment} missing ListBucket scoped to the timeseries/ prefix"

    # Only write-capable Lambdas may put objects under the timeseries/ prefix
    for fragment in ("BackendLambda", "PriceRefreshLambda"):
        role = _role_logical_id_for_lambda(template, fragment)
        resources = _resources_for_s3_action(template, role, "s3:PutObject")
        assert any(
            "timeseries/*" in resource for resource in resources
        ), f"{fragment} missing s3:PutObject on the timeseries/* object prefix"

    # TradingAgentLambda must NOT have PutObject on timeseries/ — read-only cache access
    trading_role = _role_logical_id_for_lambda(template, "TradingAgentLambda")
    trading_put_resources = _resources_for_s3_action(template, trading_role, "s3:PutObject")
    assert not any(
        "timeseries/*" in r for r in trading_put_resources
    ), "TradingAgentLambda must not have s3:PutObject on timeseries/* — read-only S3 access"


def test_grant_bucket_access_requires_list_prefix_when_allow_list_enabled() -> None:
    """A literal "" (bare string or as a tuple entry) is deliberately exempt:
    it's the explicit root-listing sentinel (issue #6110), covered separately
    by test_grant_bucket_access_accepts_root_prefix_sentinel below.
    "   " is NOT exempt — it normalizes to empty only after stripping
    whitespace, so unlike the literal "" sentinel it still carries no usable
    prefix and must still raise (see the docstring on _grant_bucket_access).
    """
    app = App()
    stack = BackendLambdaStack(app, "GrantBucketAccessValidationStack")
    fn = _lambda.Function(
        stack,
        "GrantBucketAccessValidationFn",
        runtime=_lambda.Runtime.PYTHON_3_11,
        code=_lambda.Code.from_inline("def handler(event, context):\n    return None\n"),
        handler="index.handler",
    )

    for invalid_prefix in (None, "   ", ()):
        try:
            BackendLambdaStack._grant_bucket_access(
                fn,
                bucket_name="unit-test-bucket",
                allow_read=False,
                allow_put=False,
                allow_list=True,
                list_prefix=invalid_prefix,
            )
        except ValueError:
            continue
        raise AssertionError(
            f"Expected ValueError for allow_list=True with list_prefix={invalid_prefix!r}"
        )


def test_grant_bucket_access_accepts_root_prefix_sentinel() -> None:
    """A literal "" list_prefix entry grants ListBucket conditioned on the
    exact empty s3:prefix value only — never a "/*" wildcard variant — so it
    authorizes root-level, non-recursive listing without widening access to
    the rest of the bucket (issue #6110)."""
    app = App()
    stack = BackendLambdaStack(app, "GrantBucketAccessRootPrefixStack")
    fn = _lambda.Function(
        stack,
        "GrantBucketAccessRootPrefixFn",
        runtime=_lambda.Runtime.PYTHON_3_11,
        code=_lambda.Code.from_inline("def handler(event, context):\n    return None\n"),
        handler="index.handler",
    )

    BackendLambdaStack._grant_bucket_access(
        fn,
        bucket_name="unit-test-bucket",
        allow_read=False,
        allow_put=False,
        allow_list=True,
        list_prefix=("",),
    )

    template = Template.from_stack(stack).to_json()
    role_logical_id = _role_logical_id_for_lambda(template, "GrantBucketAccessRootPrefixFn")
    conditions = _conditions_for_s3_action(template, role_logical_id, "s3:ListBucket")
    assert len(conditions) == 1, "Expected exactly one ListBucket statement"
    assert conditions[0] == {"StringLike": {"s3:prefix": [""]}}


def test_grant_bucket_access_accepts_multiple_list_prefixes() -> None:
    app = App()
    stack = BackendLambdaStack(app, "GrantBucketAccessPrefixesStack")
    fn = _lambda.Function(
        stack,
        "GrantBucketAccessPrefixesFn",
        runtime=_lambda.Runtime.PYTHON_3_11,
        code=_lambda.Code.from_inline("def handler(event, context):\n    return None\n"),
        handler="index.handler",
    )

    BackendLambdaStack._grant_bucket_access(
        fn,
        bucket_name="unit-test-bucket",
        allow_read=False,
        allow_put=False,
        allow_list=True,
        list_prefix=BACKEND_LIST_PREFIXES,
    )

    template = Template.from_stack(stack).to_json()
    role_logical_id = _role_logical_id_for_lambda(template, "GrantBucketAccessPrefixesFn")
    conditions = _conditions_for_s3_action(template, role_logical_id, "s3:ListBucket")
    assert len(conditions) == 1, "Expected exactly one ListBucket statement"

    assert conditions[0] == _expected_prefix_condition(BACKEND_LIST_PREFIXES)


def test_grant_bucket_access_scopes_put_object_to_put_prefix() -> None:
    """allow_put=True with put_prefix restricts s3:PutObject to that prefix, not the bucket."""
    app = App()
    stack = BackendLambdaStack(app, "GrantBucketAccessPutPrefixStack")
    fn = _lambda.Function(
        stack,
        "GrantBucketAccessPutPrefixFn",
        runtime=_lambda.Runtime.PYTHON_3_11,
        code=_lambda.Code.from_inline("def handler(event, context):\n    return None\n"),
        handler="index.handler",
    )

    BackendLambdaStack._grant_bucket_access(
        fn,
        bucket_name="unit-test-bucket",
        allow_read=False,
        allow_put=True,
        allow_list=False,
        put_prefix="pension-reports",
    )

    template = Template.from_stack(stack).to_json()
    role_logical_id = _role_logical_id_for_lambda(template, "GrantBucketAccessPutPrefixFn")
    put_resources = _resources_for_s3_action(template, role_logical_id, "s3:PutObject")

    assert put_resources == ["arn:aws:s3:::unit-test-bucket/pension-reports/*"]


def test_grant_bucket_access_scopes_put_object_to_put_prefix_with_bucket_construct(monkeypatch) -> None:
    """Same as test_grant_bucket_access_scopes_put_object_to_put_prefix but via the
    `bucket` (CDK IBucket construct) parameter instead of `bucket_name` (#5027) --
    _grant_bucket_access's put_prefix branch has separate arn-building code for
    each (bucket.arn_for_objects(...) vs an f-string), so the bucket_name path
    alone doesn't exercise it."""
    monkeypatch.setenv("JWT_SECRET", "test-secret")
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "test-client-id")
    app = App()
    stack = BackendLambdaStack(app, "GrantBucketAccessPutPrefixBucketStack")
    bucket = s3.Bucket(stack, "GrantBucketAccessPutPrefixBucket", bucket_name="unit-test-bucket-construct")
    fn = _lambda.Function(
        stack,
        "GrantBucketAccessPutPrefixBucketFn",
        runtime=_lambda.Runtime.PYTHON_3_11,
        code=_lambda.Code.from_inline("def handler(event, context):\n    return None\n"),
        handler="index.handler",
    )

    BackendLambdaStack._grant_bucket_access(
        fn,
        bucket=bucket,
        allow_read=False,
        allow_put=True,
        allow_list=False,
        put_prefix="pension-reports",
    )

    template = Template.from_stack(stack).to_json()
    # BackendLambdaStack's own constructor already creates its production data
    # bucket, so match on BucketName rather than taking the first
    # AWS::S3::Bucket resource -- there are two in this template.
    bucket_logical_id = next(
        logical_id
        for logical_id, resource in template["Resources"].items()
        if resource.get("Type") == "AWS::S3::Bucket"
        and resource.get("Properties", {}).get("BucketName") == "unit-test-bucket-construct"
    )
    role_logical_id = _role_logical_id_for_lambda(template, "GrantBucketAccessPutPrefixBucketFn")
    put_resources = _resources_for_s3_action(template, role_logical_id, "s3:PutObject")

    assert len(put_resources) == 1, f"Expected exactly one s3:PutObject resource, got: {put_resources}"
    # A CDK `bucket` construct resolves arn_for_objects() to a CloudFormation
    # intrinsic referencing the bucket's Arn attribute, not a plain ARN string
    # -- unlike the bucket_name path in
    # test_grant_bucket_access_scopes_put_object_to_put_prefix, which builds a
    # plain f-string. Assert on that structure plus the prefix suffix, since
    # this is exactly the code path (bucket.arn_for_objects(...)) this test
    # exists to cover.
    put_resource = ast.literal_eval(put_resources[0])
    assert set(put_resource.keys()) == {"Fn::Join"}
    separator, parts = put_resource["Fn::Join"]
    assert separator == ""
    assert parts[0] == {"Fn::GetAtt": [bucket_logical_id, "Arn"]}
    assert parts[1] == "/pension-reports/*"


def test_grant_bucket_access_put_defaults_to_bucket_wide_without_put_prefix() -> None:
    """Omitting put_prefix preserves the existing bucket-wide s3:PutObject grant."""
    app = App()
    stack = BackendLambdaStack(app, "GrantBucketAccessPutDefaultStack")
    fn = _lambda.Function(
        stack,
        "GrantBucketAccessPutDefaultFn",
        runtime=_lambda.Runtime.PYTHON_3_11,
        code=_lambda.Code.from_inline("def handler(event, context):\n    return None\n"),
        handler="index.handler",
    )

    BackendLambdaStack._grant_bucket_access(
        fn,
        bucket_name="unit-test-bucket",
        allow_read=False,
        allow_put=True,
        allow_list=False,
    )

    template = Template.from_stack(stack).to_json()
    role_logical_id = _role_logical_id_for_lambda(template, "GrantBucketAccessPutDefaultFn")
    put_resources = _resources_for_s3_action(template, role_logical_id, "s3:PutObject")

    assert put_resources == ["arn:aws:s3:::unit-test-bucket/*"]


def test_pension_report_lambda_put_object_scoped_to_pension_reports_prefix() -> None:
    """PensionReportLambda's s3:PutObject is scoped to pension-reports/*, not the whole bucket.

    PENSION_SNAPSHOTS_URI (backend_lambda_stack.py) points at
    pension-reports/pension_snapshots.json — the only path this Lambda ever
    writes to — so its write grant must not extend to accounts/ or any other
    prefix (issue #5013).
    """
    template = _stack_template()
    role = _role_logical_id_for_lambda(template, "PensionReportLambda")
    put_resources = _resources_for_s3_action(template, role, "s3:PutObject")

    assert put_resources, "Expected PensionReportLambda to have an s3:PutObject grant"
    for resource in put_resources:
        assert (
            "pension-reports/*" in str(resource)
            or "bots/*" in str(resource)
            or _is_alerts_history_object(str(resource))
        ), (
            "Expected s3:PutObject resource scoped to pension-reports/*, bots/* or the "
            f"alerts history object, got {resource!r}"
        )


def test_trend_watch_lambda_writes_only_its_own_prefix() -> None:
    """TrendWatchLambda writes reports, state and mutes under trend_watch/, and its run records under bots/.

    backend/trend_watch/storage.py and backend/bots/runs.py are its only
    writers; it never writes holdings, prices or the timeseries cache (#10476).
    """
    template = _stack_template()
    role = _role_logical_id_for_lambda(template, "TrendWatchLambda")

    put_resources = _resources_for_s3_action(template, role, "s3:PutObject")
    assert put_resources, "Expected TrendWatchLambda to have an s3:PutObject grant"
    for resource in put_resources:
        assert (
            "trend_watch/*" in str(resource)
            or "bots/*" in str(resource)
            or _is_alerts_history_object(str(resource))
        ), f"Expected s3:PutObject scoped to trend_watch/*, bots/* or the alerts history, got {resource!r}"
    assert _expected_prefix_condition(TREND_WATCH_LIST_PREFIXES) in _conditions_for_s3_action(
        template, role, "s3:ListBucket"
    ), "TrendWatchLambda s3:ListBucket must be conditioned to its audited prefixes"


def test_bots_digest_lambda_writes_only_saved_digests() -> None:
    """BotsDigestLambda writes only bots/digests/* (digests and alerted.json) and the alerts history.

    It reads run records and settings under bots/ but must never write them,
    nor anything else in the bucket (#10501).
    """
    template = _stack_template()
    role = _role_logical_id_for_lambda(template, "BotsDigestLambda")

    put_resources = [str(r) for r in _resources_for_s3_action(template, role, "s3:PutObject")]
    digest_writes = [r for r in put_resources if not _is_alerts_history_object(r)]
    assert len(digest_writes) == 1 and "/bots/digests/*" in digest_writes[0], put_resources
    assert _s3_actions_for_role(template, role) <= {"s3:GetObject", "s3:PutObject", "s3:ListBucket"}
    assert _expected_prefix_condition(BOTS_DIGEST_LIST_PREFIXES) in _conditions_for_s3_action(
        template, role, "s3:ListBucket"
    ), "BotsDigestLambda s3:ListBucket must be conditioned to accounts/ and bots/"


def test_alert_publishing_lambdas_can_persist_the_alerts_history() -> None:
    """Lambdas that publish alerts may write the one alerts history object (#10831).

    Each handler reaches backend.common.alerts.publish_alert/publish_sns_alert,
    which rewrites alerts/recent_alerts.json on every publish (#10802). The
    grant is that single object, never alerts/* (alert settings, push
    subscriptions and price triggers live there too). GetObject comes from the
    bucket-wide read grant.
    """
    template = _stack_template()
    for fragment in (
        "TradingAgentLambda",
        "TrendWatchLambda",
        "PensionReportLambda",
        "PlanBriefLambda",
        "BotsDigestLambda",
    ):
        role = _role_logical_id_for_lambda(template, fragment)
        writes = [str(r) for r in _resources_for_s3_action(template, role, "s3:PutObject")]
        reads = [str(r) for r in _resources_for_s3_action(template, role, "s3:GetObject")]
        assert sum(_is_alerts_history_object(r) for r in writes) == 1, (fragment, writes)
        assert not any("/alerts/*" in r for r in writes), (fragment, writes)
        assert any(r.endswith("'/*']]}") for r in reads), (fragment, reads)


def test_alerts_history_key_matches_backend_alerts() -> None:
    """ALERTS_HISTORY_KEY must be the key backend.common.alerts writes when
    ALERTS_HISTORY_URI is unset (#10802), or the grant covers the wrong object.
    Skipped until the backend persists alerts (it has no such key before #10802)."""
    alerts_path = _backend_common_dir() / "alerts.py"
    if "_S3_KEY" not in alerts_path.read_text(encoding="utf-8"):
        pytest.skip("backend/common/alerts.py does not persist alerts to S3 yet (#10802)")
    assert ALERTS_HISTORY_KEY == _fallback_string_literal(alerts_path, "_S3_KEY")


def test_ses_send_email_scoped_to_sender_identity_not_wildcard() -> None:
    """BackendLambda, PensionReportLambda and BotsDigestLambda's ses:SendEmail must not be `"*"`.

    These Lambdas only ever send from the WEEKLY_REPORT_FROM sender identity
    (backend/emails/*.py's `_SENDER_EMAIL`, default "no-reply@allotmint.com").
    A wildcard resource would let a compromised Lambda send email as any
    verified SES identity in the account (issue #5372).
    """
    template = _stack_template()

    for fragment in ("BackendLambda", "PensionReportLambda", "BotsDigestLambda"):
        role = _role_logical_id_for_lambda(template, fragment)
        send_email_resources = _resources_for_s3_action(template, role, "ses:SendEmail")

        assert send_email_resources, f"Expected {fragment} to have an ses:SendEmail grant"
        for resource in send_email_resources:
            assert resource != "*", f"{fragment}'s ses:SendEmail must not be scoped to '*'"
            assert (
                "identity/no-reply@allotmint.com" in resource
            ), f"Expected ses:SendEmail scoped to the sender identity, got {resource!r}"


def test_lambda_roles_do_not_have_s3_delete_permissions() -> None:
    template = _stack_template()

    role_fragments = [
        "BackendLambda",
        "PriceRefreshLambda",
        "TradingAgentLambda",
        "DividendRefreshLambda",
        "DataStewardLambda",
        "TrendWatchLambda",
        "DecisionJournalLambda",
        "RetirementReadinessLambda",
        "AllowanceGuardianLambda",
    ]
    forbidden = {"s3:DeleteObject", "s3:DeleteObjectVersion"}

    for fragment in role_fragments:
        role = _role_logical_id_for_lambda(template, fragment)
        actions = _s3_actions_for_role(template, role)
        # The one exception: BackendLambda deletes saved chat history and removed
        # accounts, asserted in test_backend_lambda_delete_is_scoped_to_chat_and_accounts.
        allowed = {"s3:DeleteObject"} if fragment == "BackendLambda" else set()
        assert (forbidden - allowed).isdisjoint(
            actions
        ), f"Found forbidden actions for {fragment}: {actions & (forbidden - allowed)}"
        # Also catch wildcard grants which implicitly include delete
        assert (
            "s3:*" not in actions and "*" not in actions
        ), f"Found wildcard grant for {fragment} which implicitly includes delete"


def _cfn_actions_for_role_name(raw_template: dict, role_name: str) -> set[str]:
    """Return cloudformation:* actions from policies attached to an imported role by name."""
    actions: set[str] = set()
    for res in raw_template["Resources"].values():
        if res.get("Type") != "AWS::IAM::Policy":
            continue
        if role_name not in res.get("Properties", {}).get("Roles", []):
            continue
        for stmt in res["Properties"]["PolicyDocument"].get("Statement", []):
            action = stmt.get("Action", [])
            if isinstance(action, str):
                action = [action]
            for a in action:
                if a.startswith("cloudformation:") or a == "*":
                    actions.add(a)
    return actions


def test_no_cfn_changeset_grant_in_backend_lambda_stack(monkeypatch) -> None:
    """BackendLambdaStack must NOT contain a cloudformation:CreateChangeSet grant.
    The grant was moved to StaticSiteStack (deployed first in the workflow) so it is
    stable across BackendLambdaStack structural changes. See #3192."""
    role_arn = "arn:aws:iam::123456789012:role/allotmint-github-deploy"
    monkeypatch.setenv("GITHUB_DEPLOY_ROLE_ARN", role_arn)
    monkeypatch.setenv("JWT_SECRET", "test-secret")
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "test-client-id")
    app = App()
    stack = BackendLambdaStack(app, "BackendLambdaStackCfnGrantTest")
    cfn_actions = _cfn_actions_for_role_name(
        Template.from_stack(stack).to_json(), "allotmint-github-deploy"
    )
    assert "cloudformation:CreateChangeSet" not in cfn_actions, (
        "cloudformation:CreateChangeSet must not be in BackendLambdaStack; "
        "it lives in StaticSiteStack (see #3192)"
    )


def _lambda_invoke_actions_for_role_name(raw_template: dict, role_name: str) -> set[str]:
    """Return lambda:* actions from policies attached to an imported role by name."""
    actions: set[str] = set()
    for res in raw_template["Resources"].values():
        if res.get("Type") != "AWS::IAM::Policy":
            continue
        if role_name not in str(res.get("Properties", {}).get("Roles", [])):
            continue
        for stmt in res["Properties"]["PolicyDocument"].get("Statement", []):
            action = stmt.get("Action", [])
            if isinstance(action, str):
                action = [action]
            for a in action:
                if a.startswith("lambda:") or a == "*":
                    actions.add(a)
    return actions


def test_deploy_role_gets_lambda_invoke_on_price_refresh_alias(monkeypatch) -> None:
    """BackendLambdaStack must grant lambda:InvokeFunction to the deploy role on the
    PriceRefreshLambda live alias so the CI 'Warm price snapshot' step can invoke it.
    See issue #3368."""
    role_arn = "arn:aws:iam::123456789012:role/allotmint-github-deploy"
    monkeypatch.setenv("GITHUB_DEPLOY_ROLE_ARN", role_arn)
    monkeypatch.setenv("JWT_SECRET", "test-secret")
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "test-client-id")
    app = App()
    stack = BackendLambdaStack(app, "BackendLambdaStackLambdaInvokeTest")
    raw = Template.from_stack(stack).to_json()
    lambda_actions = _lambda_invoke_actions_for_role_name(raw, "allotmint-github-deploy")
    assert "lambda:InvokeFunction" in lambda_actions, (
        "lambda:InvokeFunction must be granted to the deploy role in BackendLambdaStack "
        "so the CI warm-price-snapshot step can invoke PriceRefreshLambda:live. See #3368."
    )


def test_no_lambda_invoke_grant_when_github_deploy_role_arn_absent(monkeypatch) -> None:
    """When GITHUB_DEPLOY_ROLE_ARN is unset, BackendLambdaStack must not grant
    lambda:InvokeFunction to any imported deploy role. See issue #3368."""
    monkeypatch.delenv("GITHUB_DEPLOY_ROLE_ARN", raising=False)
    monkeypatch.setenv("JWT_SECRET", "test-secret")
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "test-client-id")
    app = App()
    stack = BackendLambdaStack(app, "BackendLambdaStackNoLambdaInvokeTest")
    raw = Template.from_stack(stack).to_json()
    lambda_actions = _lambda_invoke_actions_for_role_name(raw, "allotmint-github-deploy")
    assert "lambda:InvokeFunction" not in lambda_actions, (
        "Expected no lambda:InvokeFunction grant for the deploy role in BackendLambdaStack "
        "when GITHUB_DEPLOY_ROLE_ARN is unset"
    )


def _lambda_invoke_resources_for_role_name(raw_template: dict, role_name: str) -> list[str]:
    """Return Resource ARNs from statements that grant lambda:InvokeFunction to the role."""
    found: list[str] = []
    for res in raw_template["Resources"].values():
        if res.get("Type") != "AWS::IAM::Policy":
            continue
        if role_name not in str(res.get("Properties", {}).get("Roles", [])):
            continue
        policy_doc = res.get("Properties", {}).get("PolicyDocument", {})
        for stmt in policy_doc.get("Statement", []):
            actions = stmt.get("Action", [])
            if isinstance(actions, str):
                actions = [actions]
            if "lambda:InvokeFunction" not in actions:
                continue
            stmt_resources = stmt.get("Resource", [])
            if isinstance(stmt_resources, (str, dict)):
                stmt_resources = [stmt_resources]
            for r in stmt_resources:
                found.append(r if isinstance(r, str) else str(r))
    return found


def test_lambda_invoke_grant_scoped_to_alias_arn(monkeypatch) -> None:
    """Verify that lambda:InvokeFunction is scoped to the PriceRefreshLambda live alias ARN,
    not a wildcard resource. See issue #3378."""
    role_arn = "arn:aws:iam::123456789012:role/allotmint-github-deploy"
    monkeypatch.setenv("GITHUB_DEPLOY_ROLE_ARN", role_arn)
    monkeypatch.setenv("JWT_SECRET", "test-secret")
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "test-client-id")
    app = App()
    stack = BackendLambdaStack(app, "BackendLambdaStackLambdaAliasTest")
    raw = Template.from_stack(stack).to_json()
    resources = _lambda_invoke_resources_for_role_name(raw, "allotmint-github-deploy")
    assert (
        resources
    ), "Expected lambda:InvokeFunction to be granted to the deploy role, but no Resource found"
    for resource in resources:
        assert (
            "live" in resource.lower()
        ), f"Expected lambda:InvokeFunction resource to include the ':live' alias, got: {resource}"
        assert (
            "*" not in resource
        ), f"Expected lambda:InvokeFunction resource to be scoped (no wildcard), got: {resource}"


def _s3_statements_for_role_name(raw_template: dict, role_name: str) -> list[dict]:
    """Return policy statements attached to the named role that grant S3 actions."""
    found: list[dict] = []
    for res in raw_template["Resources"].values():
        if res.get("Type") != "AWS::IAM::Policy":
            continue
        if role_name not in str(res.get("Properties", {}).get("Roles", [])):
            continue
        policy_doc = res.get("Properties", {}).get("PolicyDocument", {})
        for stmt in policy_doc.get("Statement", []):
            actions = stmt.get("Action", [])
            if isinstance(actions, str):
                actions = [actions]
            if any(a.startswith("s3:") for a in actions):
                found.append(stmt)
    return found


def test_deploy_role_gets_read_access_to_price_snapshot(monkeypatch) -> None:
    """BackendLambdaStack must grant the deploy role s3:GetObject on
    prices/latest_prices.json and a prefix-scoped s3:ListBucket so the CI
    'Warm price snapshot' step's head-object check succeeds without a 403.
    CDK-managed so the grant re-applies on every deploy and cannot drift out
    of sync with the manually-run bootstrap script. See #3191, #3639."""
    role_arn = "arn:aws:iam::123456789012:role/allotmint-github-deploy"
    monkeypatch.setenv("GITHUB_DEPLOY_ROLE_ARN", role_arn)
    monkeypatch.setenv("JWT_SECRET", "test-secret")
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "test-client-id")
    app = App()
    stack = BackendLambdaStack(app, "BackendLambdaStackDeployRoleS3ReadTest")
    raw = Template.from_stack(stack).to_json()
    statements = _s3_statements_for_role_name(raw, "allotmint-github-deploy")

    get_object_resources: list[str] = []
    list_bucket_statements: list[dict] = []
    for stmt in statements:
        actions = stmt.get("Action", [])
        if isinstance(actions, str):
            actions = [actions]
        resources = stmt.get("Resource", [])
        if isinstance(resources, (str, dict)):
            resources = [resources]
        if "s3:GetObject" in actions:
            get_object_resources.extend(r if isinstance(r, str) else str(r) for r in resources)
        if "s3:ListBucket" in actions:
            list_bucket_statements.append(stmt)

    assert any("prices/latest_prices.json" in r for r in get_object_resources), (
        "Expected the deploy role to be granted s3:GetObject on prices/latest_prices.json "
        f"in BackendLambdaStack, got resources: {get_object_resources}"
    )
    assert list_bucket_statements, (
        "Expected the deploy role to be granted a prefix-scoped s3:ListBucket in "
        "BackendLambdaStack so the 'Warm price snapshot' head-object check can succeed"
    )
    assert any(
        stmt.get("Condition", {}).get("StringLike", {}).get("s3:prefix") == ["prices", "prices/*"]
        for stmt in list_bucket_statements
    ), (
        "Expected the deploy role's s3:ListBucket grant to be scoped to the 'prices' "
        f"prefix, got statements: {list_bucket_statements}"
    )


def test_no_s3_grant_to_deploy_role_when_github_deploy_role_arn_absent(monkeypatch) -> None:
    """When GITHUB_DEPLOY_ROLE_ARN is unset, BackendLambdaStack must not grant
    any S3 permissions to an imported deploy role."""
    monkeypatch.delenv("GITHUB_DEPLOY_ROLE_ARN", raising=False)
    monkeypatch.setenv("JWT_SECRET", "test-secret")
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "test-client-id")
    app = App()
    stack = BackendLambdaStack(app, "BackendLambdaStackNoDeployRoleS3Test")
    raw = Template.from_stack(stack).to_json()
    statements = _s3_statements_for_role_name(raw, "allotmint-github-deploy")
    assert not statements, (
        "Expected no S3 grants for the deploy role in BackendLambdaStack when "
        f"GITHUB_DEPLOY_ROLE_ARN is unset, found: {statements}"
    )


def test_backend_lambda_can_read_and_probe_the_nav_store() -> None:
    """BackendLambda reads s3://$DATA_BUCKET/nav/navs.csv (backend/common/nav.py).

    GetObject comes from the bucket-wide object grant (arn_for_objects("*")),
    and ListBucket on nav/ makes a missing file a NoSuchKey rather than a 403.
    """
    template = _stack_template()
    backend_role = _role_logical_id_for_lambda(template, "BackendLambda")

    get_resources = _resources_for_s3_action(template, backend_role, "s3:GetObject")
    assert any(
        "PortfolioDataBucket" in arn and "'/*'" in arn for arn in get_resources
    ), f"BackendLambda s3:GetObject must cover every object incl. nav/navs.csv: {get_resources}"

    conditions = _conditions_for_s3_action(template, backend_role, "s3:ListBucket")
    assert any(
        {"nav", "nav/*"} <= set(condition.get("StringLike", {}).get("s3:prefix", []))
        for condition in conditions
    ), "BackendLambda s3:ListBucket must include the nav/ prefix"


def _logs_statements_for_role_name(raw_template: dict, role_name: str) -> list[dict]:
    """Return policy statements attached to the named role that grant logs:* actions."""
    found: list[dict] = []
    for res in raw_template["Resources"].values():
        if res.get("Type") != "AWS::IAM::Policy":
            continue
        if role_name not in str(res.get("Properties", {}).get("Roles", [])):
            continue
        policy_doc = res.get("Properties", {}).get("PolicyDocument", {})
        for stmt in policy_doc.get("Statement", []):
            actions = stmt.get("Action", [])
            if isinstance(actions, str):
                actions = [actions]
            if any(a.startswith("logs:") for a in actions):
                found.append(stmt)
    return found


def test_deploy_role_gets_filter_log_events_on_backend_log_group(monkeypatch) -> None:
    """BackendLambdaStack must grant the deploy role logs:FilterLogEvents scoped to
    the BackendLambda log group ARN so the 'Fetch BackendLambda CloudWatch logs'
    deploy steps can read post-deploy logs instead of getting AccessDeniedException.
    CDK-managed so the grant re-applies on every deploy. See #3742."""
    role_arn = "arn:aws:iam::123456789012:role/allotmint-github-deploy"
    monkeypatch.setenv("GITHUB_DEPLOY_ROLE_ARN", role_arn)
    monkeypatch.setenv("JWT_SECRET", "test-secret")
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "test-client-id")
    app = App()
    stack = BackendLambdaStack(app, "BackendLambdaStackDeployRoleLogsTest")
    raw = Template.from_stack(stack).to_json()
    statements = _logs_statements_for_role_name(raw, "allotmint-github-deploy")

    filter_log_events_resources: list[str] = []
    for stmt in statements:
        actions = stmt.get("Action", [])
        if isinstance(actions, str):
            actions = [actions]
        if "logs:FilterLogEvents" not in actions:
            continue
        resources = stmt.get("Resource", [])
        if isinstance(resources, (str, dict)):
            resources = [resources]
        filter_log_events_resources.extend(r if isinstance(r, str) else str(r) for r in resources)

    assert filter_log_events_resources, (
        "Expected the deploy role to be granted logs:FilterLogEvents in "
        f"BackendLambdaStack, got statements: {statements}"
    )
    for resource in filter_log_events_resources:
        assert "*" not in resource, (
            f"Expected logs:FilterLogEvents resource to be scoped to the BackendLambda "
            f"log group ARN (no wildcard), got: {resource}"
        )
        assert "BackendLambdaLogGroup" in resource, (
            f"Expected logs:FilterLogEvents resource to reference the BackendLambda "
            f"log group, got: {resource}"
        )


def test_deploy_role_gets_describe_log_streams_on_backend_log_group(monkeypatch) -> None:
    """BackendLambdaStack must grant the deploy role logs:DescribeLogStreams scoped to
    the BackendLambda log group ARN so log inspection tooling can enumerate log
    streams without an AccessDeniedException. CDK-managed so the grant re-applies
    on every deploy, following the #3191 pattern. See #3768."""
    role_arn = "arn:aws:iam::123456789012:role/allotmint-github-deploy"
    monkeypatch.setenv("GITHUB_DEPLOY_ROLE_ARN", role_arn)
    monkeypatch.setenv("JWT_SECRET", "test-secret")
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "test-client-id")
    app = App()
    stack = BackendLambdaStack(app, "BackendLambdaStackDeployRoleDescribeLogsTest")
    raw = Template.from_stack(stack).to_json()
    statements = _logs_statements_for_role_name(raw, "allotmint-github-deploy")

    describe_log_streams_resources: list[str] = []
    for stmt in statements:
        actions = stmt.get("Action", [])
        if isinstance(actions, str):
            actions = [actions]
        if "logs:DescribeLogStreams" not in actions:
            continue
        resources = stmt.get("Resource", [])
        if isinstance(resources, (str, dict)):
            resources = [resources]
        describe_log_streams_resources.extend(
            r if isinstance(r, str) else str(r) for r in resources
        )

    assert describe_log_streams_resources, (
        "Expected the deploy role to be granted logs:DescribeLogStreams in "
        f"BackendLambdaStack, got statements: {statements}"
    )
    for resource in describe_log_streams_resources:
        assert "*" not in resource, (
            f"Expected logs:DescribeLogStreams resource to be scoped to the BackendLambda "
            f"log group ARN (no wildcard), got: {resource}"
        )
        assert "BackendLambdaLogGroup" in resource, (
            f"Expected logs:DescribeLogStreams resource to reference the BackendLambda "
            f"log group, got: {resource}"
        )


def test_no_logs_grant_to_deploy_role_when_github_deploy_role_arn_absent(monkeypatch) -> None:
    """When GITHUB_DEPLOY_ROLE_ARN is unset, BackendLambdaStack must not grant
    any CloudWatch Logs permissions to an imported deploy role."""
    monkeypatch.delenv("GITHUB_DEPLOY_ROLE_ARN", raising=False)
    monkeypatch.setenv("JWT_SECRET", "test-secret")
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "test-client-id")
    app = App()
    stack = BackendLambdaStack(app, "BackendLambdaStackNoDeployRoleLogsTest")
    raw = Template.from_stack(stack).to_json()
    statements = _logs_statements_for_role_name(raw, "allotmint-github-deploy")
    assert not statements, (
        "Expected no CloudWatch Logs grants for the deploy role in BackendLambdaStack "
        f"when GITHUB_DEPLOY_ROLE_ARN is unset, found: {statements}"
    )


def test_backend_lambda_gets_filter_log_events_on_own_log_group() -> None:
    """BackendLambda's own execution role must be granted logs:FilterLogEvents
    scoped to its own log group so GET /logs
    (backend/routes/logs.py::_read_cloudwatch_logs()) can read recent backend
    output on AWS instead of getting AccessDeniedException. See issue #6140."""
    template = _stack_template()
    backend_role = _role_logical_id_for_lambda(template, "BackendLambda")

    filter_log_events_resources: list[str] = []
    for resource in template["Resources"].values():
        if resource.get("Type") != "AWS::IAM::Policy":
            continue
        roles = resource.get("Properties", {}).get("Roles", [])
        role_refs = {
            r["Ref"] for r in roles if isinstance(r, dict) and isinstance(r.get("Ref"), str)
        }
        if backend_role not in role_refs:
            continue
        policy_doc = resource.get("Properties", {}).get("PolicyDocument", {})
        for stmt in policy_doc.get("Statement", []):
            actions = stmt.get("Action", [])
            if isinstance(actions, str):
                actions = [actions]
            if "logs:FilterLogEvents" not in actions:
                continue
            resources = stmt.get("Resource", [])
            if isinstance(resources, (str, dict)):
                resources = [resources]
            filter_log_events_resources.extend(
                r if isinstance(r, str) else str(r) for r in resources
            )

    assert filter_log_events_resources, (
        "Expected BackendLambda's own role to be granted logs:FilterLogEvents, "
        f"got no matching statements for role {backend_role}"
    )
    for resource in filter_log_events_resources:
        assert "*" not in resource, (
            f"Expected logs:FilterLogEvents resource to be scoped to the BackendLambda "
            f"log group ARN (no wildcard), got: {resource}"
        )
        assert "BackendLambdaLogGroup" in resource, (
            f"Expected logs:FilterLogEvents resource to reference the BackendLambda "
            f"log group, got: {resource}"
        )


def test_backend_lambda_gets_scoped_cost_explorer_read_access() -> None:
    """BackendLambda's role must be granted read-only Cost Explorer access.

    GET /admin/aws-costs (backend/routes/aws_costs_admin.py) calls
    ce:GetCostAndUsage; Cost Explorer has no resource-level ARNs so the
    statement is necessarily Resource="*", but the grant must never widen to
    a wildcard action (``ce:*``) or include any write action (issue #8016).
    """
    template = _stack_template()
    backend_role = _role_logical_id_for_lambda(template, "BackendLambda")

    cost_resources = _resources_for_s3_action(template, backend_role, "ce:GetCostAndUsage")
    assert cost_resources, "Expected BackendLambda's role to be granted ce:GetCostAndUsage"

    all_actions: set[str] = set()
    for resource in template["Resources"].values():
        if resource.get("Type") != "AWS::IAM::Policy":
            continue
        roles = resource.get("Properties", {}).get("Roles", [])
        role_refs = {
            r["Ref"] for r in roles if isinstance(r, dict) and isinstance(r.get("Ref"), str)
        }
        if backend_role not in role_refs:
            continue
        for stmt in resource["Properties"]["PolicyDocument"].get("Statement", []):
            actions = stmt.get("Action", [])
            if isinstance(actions, str):
                actions = [actions]
            all_actions.update(actions)

    ce_actions = {a for a in all_actions if a == "ce:*" or a.startswith("ce:")}
    assert ce_actions == {"ce:GetCostAndUsage"}, (
        "Expected BackendLambda's Cost Explorer permissions to be exactly "
        f"{{'ce:GetCostAndUsage'}}, got: {ce_actions}"
    )


def _fallback_string_literal(source_path: Path, assigned_name: str) -> str:
    """Statically extract the fallback string literal assigned to ``assigned_name``.

    Parses the source with ``ast`` instead of importing the module, since the
    CDK test environment does not install backend runtime dependencies (e.g.
    ``pyyaml`` pulled in transitively via ``backend/__init__.py`` ->
    ``backend/config.py``). Walks the assignment's value expression for the
    first string constant that isn't the env var name itself or the
    ``.strip()`` argument.
    """
    tree = ast.parse(source_path.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if not isinstance(node, ast.Assign):
            continue
        if not any(isinstance(t, ast.Name) and t.id == assigned_name for t in node.targets):
            continue
        for sub in ast.walk(node.value):
            if (
                isinstance(sub, ast.Constant)
                and isinstance(sub.value, str)
                and sub.value not in (assigned_name, "/")
            ):
                return sub.value
    raise AssertionError(
        f"Could not statically find a fallback literal for {assigned_name!r} in {source_path}"
    )


def test_writable_accounts_prefix_matches_backend_data_providers() -> None:
    """The CDK stack's WRITABLE_ACCOUNTS_PREFIX literal must match the Python
    backend's fallback literal in backend.common.data_providers, since CDK
    passes its value into the Lambda's WRITABLE_ACCOUNTS_PREFIX env var and
    data_providers only falls back to its own literal when that env var is
    unset. See issue #4323."""
    providers_path = _backend_common_dir() / "data_providers.py"
    backend_prefix = _fallback_string_literal(providers_path, "WRITABLE_ACCOUNTS_PREFIX")

    assert WRITABLE_ACCOUNTS_PREFIX == backend_prefix, (
        "CDK's WRITABLE_ACCOUNTS_PREFIX ('{}') has drifted from "
        "backend.common.data_providers.WRITABLE_ACCOUNTS_PREFIX ('{}')".format(
            WRITABLE_ACCOUNTS_PREFIX, backend_prefix
        )
    )


def test_metadata_prefix_matches_backend_instruments_s3_location() -> None:
    """The CDK stack's METADATA_PREFIX literal must match the Python backend's
    fallback literal in backend.common.instruments._s3_location(), since CDK
    passes its value into the Lambda's METADATA_PREFIX env var and
    _s3_location() only falls back to its own literal when that env var is
    unset. See issue #4930 (the constants going out of sync would silently
    change where auto-created instrument metadata is written)."""
    instruments_path = _backend_common_dir() / "instruments.py"
    backend_prefix = _fallback_string_literal(instruments_path, "prefix")

    assert METADATA_PREFIX == backend_prefix, (
        "CDK's METADATA_PREFIX ('{}') has drifted from the fallback literal in "
        "backend.common.instruments._s3_location() ('{}')".format(METADATA_PREFIX, backend_prefix)
    )


# Every module-level *_PREFIX string constant in backend_lambda_stack.py that is
# duplicated in a backend fallback literal (see issue #4933's audit) must have a
# corresponding cross-check test above. If this set drifts from what's actually
# declared in the stack, either a new duplicated constant needs a cross-check
# test, or this set is stale and should be trimmed.
# CHAT_HISTORY_PREFIX is not duplicated: the backend has no S3 fallback for it
# and only learns the location from CHAT_HISTORY_STORAGE_URI (#8870), which
# test_backend_lambda_chat_history_env_points_at_the_chat_prefix checks.
# PLAN_BRIEFS_PREFIX reaches the backend only via PLAN_BRIEFS_URI (#10475); its
# name matches backend.plan_brief.store.PLAN_BRIEFS_DIRNAME, checked by
# test_plan_brief_prefix_matches_backend_and_env.
# PLAN_VERDICTS_PREFIX likewise reaches the backend only via PLAN_VERDICTS_URI
# (#12079); its name matches backend.common.plan_verdict.PLAN_VERDICTS_DIRNAME,
# checked by test_plan_verdicts_prefix_matches_backend_and_env.
# RETIREMENT_READINESS_PREFIX matches backend.retirement.history.STORE_DIRNAME,
# checked by test_retirement_readiness_store_points_at_its_prefix (#10509).
# BOTS_PREFIX is not duplicated either: the backend's only fallback is a local
# file:// path and it learns the S3 location from BOTS_STORAGE_URI (#10477),
# which test_bot_lambdas_share_the_bots_storage_prefix checks.
# PLANS_PREFIX and DECISION_JOURNAL_PREFIX reach the backend only via PLANS_URI
# and DECISION_JOURNAL_URI (#11159); their names match the backend's local
# directory names, checked by test_plans_and_decision_journal_live_in_s3.
# DATA_STEWARD_REPORTS_PREFIX likewise: backend/data_steward/store.py has no S3
# fallback and learns the location from DATA_STEWARD_REPORTS_URI (#10471), which
# test_data_steward_lambda_is_read_only_except_its_reports checks.
# GOALS_PREFIX likewise: backend/common/goals.py falls back to local file:// paths
# and learns the S3 objects from GOALS_STORAGE_URI / GOAL_HISTORY_STORAGE_URI
# (#11292), which test_backend_lambda_goals_env_points_at_goals_objects checks.
# LAST_VISIT_PREFIX duplicates backend.common.last_visit.S3_PREFIX (#11195),
# checked by test_backend_lambda_keeps_last_visit_records_under_their_own_prefix.
# CONTRIBUTION_SCHEDULES_PREFIX reaches the backend only via
# CONTRIBUTION_SCHEDULES_URI (#10495); its name matches
# backend.allowance_guardian.schedule.SCHEDULES_DIRNAME, checked by
# test_plans_and_decision_journal_live_in_s3.
_COVERED_STACK_PREFIX_CONSTANTS = frozenset(
    {
        "WRITABLE_ACCOUNTS_PREFIX",
        "METADATA_PREFIX",
        "CHAT_HISTORY_PREFIX",
        "PLAN_BRIEFS_PREFIX",
        "PLAN_VERDICTS_PREFIX",
        "RETIREMENT_READINESS_PREFIX",
        "BOTS_PREFIX",
        "DATA_STEWARD_REPORTS_PREFIX",
        "PLANS_PREFIX",
        "DECISION_JOURNAL_PREFIX",
        "GOALS_PREFIX",
        "LAST_VISIT_PREFIX",
        "CONTRIBUTION_SCHEDULES_PREFIX",
    }
)


def test_no_uncovered_duplicated_prefix_constants_in_backend_lambda_stack() -> None:
    """Guards the issue #4933 audit finding: WRITABLE_ACCOUNTS_PREFIX and
    METADATA_PREFIX are the only module-level ``*_PREFIX`` string constants in
    ``backend_lambda_stack.py`` that duplicate a backend fallback literal, and
    both already have a cross-check test. If a future change adds another
    ``*_PREFIX`` constant here, this test fails as a reminder to either add a
    matching cross-check test (and extend the covered set above) or, if the
    new constant isn't actually duplicated in the backend, confirm that and
    extend the set to acknowledge it's out of scope."""
    stack_path = CDK_DIR / "stacks" / "backend_lambda_stack.py"
    tree = ast.parse(stack_path.read_text(encoding="utf-8"))

    declared_prefix_constants = {
        target.id
        for node in tree.body
        if isinstance(node, ast.Assign)
        for target in node.targets
        if isinstance(target, ast.Name)
        and target.id.endswith("_PREFIX")
        and isinstance(node.value, ast.Constant)
        and isinstance(node.value.value, str)
    }

    assert declared_prefix_constants == _COVERED_STACK_PREFIX_CONSTANTS, (
        "Module-level *_PREFIX string constants in backend_lambda_stack.py "
        f"({sorted(declared_prefix_constants)}) no longer match the audited/covered "
        f"set ({sorted(_COVERED_STACK_PREFIX_CONSTANTS)}). Add a cross-check test "
        "for any new constant that duplicates a backend fallback literal, or "
        "update _COVERED_STACK_PREFIX_CONSTANTS if it's confirmed out of scope."
    )


def test_grant_bucket_access_raises_on_no_permissions() -> None:
    class _MockFn:
        def add_to_role_policy(self, policy_statement: object) -> None:
            raise AssertionError(
                "add_to_role_policy should not be called when no permissions are enabled"
            )

    mock_fn = _MockFn()

    with pytest.raises(ValueError, match="no permissions enabled"):
        BackendLambdaStack._grant_bucket_access(
            mock_fn,
            bucket_name="test-bucket",
            allow_read=False,
            allow_put=False,
            allow_list=False,
        )


def test_backend_lambda_delete_is_scoped_to_chat_and_accounts() -> None:
    """DeleteObject serves chat history (#8870) and account removal (#11615), nothing wider."""
    template = _stack_template()
    backend_role = _role_logical_id_for_lambda(template, "BackendLambda")

    delete_resources = _resources_for_s3_action(template, backend_role, "s3:DeleteObject")
    prefixes = set()
    for resource in delete_resources:
        matched = [p for p in ("chat", "writable-accounts") if resource.rstrip("']}").endswith(f"/{p}/*")]
        assert matched, f"BackendLambda s3:DeleteObject is wider than expected: {resource}"
        prefixes.update(matched)
    assert prefixes == {"chat", "writable-accounts"}

    list_conditions = _conditions_for_s3_action(template, backend_role, "s3:ListBucket")
    assert {"StringLike": {"s3:prefix": ["chat", "chat/*"]}} in list_conditions


def test_backend_lambda_can_read_and_write_saved_watchlists() -> None:
    """Saved watchlists (#10713) live at watchlists/<hash>.json; ListBucket is covered above.

    Get/Put come from the bucket-wide object grant, so narrowing that grant
    must keep watchlists/* or every save in AWS fails.
    """
    template = _stack_template()
    backend_role = _role_logical_id_for_lambda(template, "BackendLambda")
    for action in ("s3:GetObject", "s3:PutObject"):
        resources = _resources_for_s3_action(template, backend_role, action)
        assert any(r.endswith("'/*']]}") or r.endswith("'/watchlists/*']]}") for r in resources), (
            f"BackendLambda needs {action} on watchlists/*, got {resources}"
        )


def test_backend_lambda_keeps_last_visit_records_under_their_own_prefix() -> None:
    """Last-visit records (#11195) live at last_visit/<hash>.json, not under watchlists/.

    The env URI and the backend fallback name the granted prefix; Get/Put come
    from the bucket-wide object grant and ListBucket makes a first visit a
    NoSuchKey rather than a 403.
    """
    from stacks.backend_lambda_stack import LAST_VISIT_PREFIX

    # Parsed, not imported: the CDK test env has no backend runtime deps.
    source = _backend_common_dir() / "last_visit.py"
    assert LAST_VISIT_PREFIX == _fallback_string_literal(source, "S3_PREFIX")

    template = _stack_template()
    parts = _lambda_env(template, "BackendLambda")["LAST_VISIT_STORAGE_URI"]["Fn::Join"][1]
    assert parts[0] == "s3://" and parts[-1] == f"/{LAST_VISIT_PREFIX}"

    role = _role_logical_id_for_lambda(template, "BackendLambda")
    for action in ("s3:GetObject", "s3:PutObject"):
        resources = _resources_for_s3_action(template, role, action)
        assert any(r.endswith("'/*']]}") for r in resources), (
            f"BackendLambda needs {action} on {LAST_VISIT_PREFIX}/*, got {resources}"
        )


def test_backend_lambda_chat_history_env_points_at_the_chat_prefix() -> None:
    template = _stack_template()
    backend_fn = next(
        resource
        for logical_id, resource in template["Resources"].items()
        if resource.get("Type") == "AWS::Lambda::Function" and "BackendLambda" in logical_id
    )
    uri = backend_fn["Properties"]["Environment"]["Variables"]["CHAT_HISTORY_STORAGE_URI"]
    parts = uri["Fn::Join"][1]
    assert parts[0] == "s3://" and parts[-1] == "/chat"


def _lambda_env(template: dict, name_fragment: str) -> dict:
    fn = next(
        resource
        for logical_id, resource in template["Resources"].items()
        if resource.get("Type") == "AWS::Lambda::Function" and name_fragment in logical_id
    )
    return fn["Properties"]["Environment"]["Variables"]


def test_bot_lambdas_share_the_bots_storage_prefix() -> None:
    """Scheduled jobs write run records where the backend reads them (#10477)."""
    template = _stack_template()
    for fragment in (
        "BackendLambda",
        "PriceRefreshLambda",
        "TradingAgentLambda",
        "DividendRefreshLambda",
        "PensionReportLambda",
        "DataStewardLambda",
        "TrendWatchLambda",
        "DecisionJournalLambda",
        "RetirementReadinessLambda",
        "AllowanceGuardianLambda",
    ):
        parts = _lambda_env(template, fragment)["BOTS_STORAGE_URI"]["Fn::Join"][1]
        assert parts[0] == "s3://" and parts[-1] == "/bots", fragment


def test_bot_lambdas_can_read_and_write_their_run_records() -> None:
    """The runner reads run records (busy/cadence checks) and writes them (#10477)."""
    template = _stack_template()
    for fragment in (
        "PriceRefreshLambda",
        "TradingAgentLambda",
        "DividendRefreshLambda",
        "PensionReportLambda",
        "DataStewardLambda",
        "TrendWatchLambda",
        "DecisionJournalLambda",
        "RetirementReadinessLambda",
        "AllowanceGuardianLambda",
    ):
        role = _role_logical_id_for_lambda(template, fragment)
        reads = [str(r) for r in _resources_for_s3_action(template, role, "s3:GetObject")]
        writes = [str(r) for r in _resources_for_s3_action(template, role, "s3:PutObject")]
        assert any(r.endswith("'/*']]}") or "/bots/*" in r for r in reads), (fragment, reads)
        assert any(r.endswith("'/*']]}") or "/bots/*" in r for r in writes), (fragment, writes)


def test_backend_lambda_can_start_each_bot_lambda() -> None:
    """Run now invokes the bot's own Lambda; the backend must know and may invoke each (#10477)."""
    template = _stack_template()
    # tests/backend/bots/test_runs.py checks the backend reads this same name.
    mapping = str(_lambda_env(template, "BackendLambda")["BOT_LAMBDA_FUNCTIONS"])
    for bot_id in (
        "price-refresh",
        "trading-agent",
        "dividend-refresh",
        "pension-report",
        "data-steward",
        "trend-watch",
        "decision-journal",
        "retirement-readiness",
        "allowance-guardian",
    ):
        assert bot_id in mapping
    backend_role = _role_logical_id_for_lambda(template, "BackendLambda")
    invoke_statements = [
        statement
        for resource in template["Resources"].values()
        if resource.get("Type") == "AWS::IAM::Policy"
        and {"Ref": backend_role} in resource["Properties"].get("Roles", [])
        for statement in resource["Properties"]["PolicyDocument"]["Statement"]
        if "lambda:InvokeFunction" in statement.get("Action", [])
        or statement.get("Action") == "lambda:InvokeFunction"
    ]
    assert invoke_statements, "BackendLambda needs lambda:InvokeFunction on the bot Lambdas"


def test_chat_history_expires_after_the_agreed_retention() -> None:
    """Saved chats hold portfolio details: they expire 90 days after their last save,
    and superseded or deleted versions after a day (#8870)."""
    template = _stack_template()
    buckets = [
        resource
        for logical_id, resource in template["Resources"].items()
        if resource.get("Type") == "AWS::S3::Bucket" and "PortfolioDataBucket" in logical_id
    ]
    assert len(buckets) == 1
    rules = buckets[0]["Properties"]["LifecycleConfiguration"]["Rules"]
    chat_rules = [rule for rule in rules if rule.get("Prefix") == "chat/"]
    assert chat_rules == [
        {
            "Id": "ExpireChatHistory",
            "Prefix": "chat/",
            "Status": "Enabled",
            "ExpirationInDays": 90,
            "NoncurrentVersionExpiration": {"NoncurrentDays": 1},
        }
    ]


def _rule_targeting(template: dict, lambda_fragment: str) -> dict:
    lambda_ids = [
        logical_id
        for logical_id, resource in template["Resources"].items()
        if resource.get("Type") == "AWS::Lambda::Function" and lambda_fragment in logical_id
    ]
    for resource in template["Resources"].values():
        if resource.get("Type") != "AWS::Events::Rule":
            continue
        for target in resource["Properties"].get("Targets", []):
            arn = target.get("Arn", {})
            if isinstance(arn, dict) and arn.get("Fn::GetAtt", [None])[0] in lambda_ids:
                return resource["Properties"]
    raise AssertionError(f"No EventBridge rule targets {lambda_fragment}")


def test_data_steward_lambda_runs_nightly_after_price_refresh() -> None:
    """DataStewardLambda (#10471) runs at 02:00 UTC, after the 00:00 price refresh, with no retries."""
    template = _stack_template()
    rule = _rule_targeting(template, "DataStewardLambda")
    assert rule["ScheduleExpression"] == "cron(0 2 * * ? *)"
    assert rule["Targets"][0]["RetryPolicy"]["MaximumRetryAttempts"] == 0


def test_data_steward_lambda_is_read_only_except_its_reports() -> None:
    """DataStewardLambda reads data and writes only its reports and bot run records (#10471)."""
    template = _stack_template()
    role = _role_logical_id_for_lambda(template, "DataStewardLambda")

    assert _s3_actions_for_role(template, role) == {"s3:GetObject", "s3:PutObject"}
    put_resources = _resources_for_s3_action(template, role, "s3:PutObject")
    assert put_resources, "Expected DataStewardLambda to have an s3:PutObject grant"
    for resource in put_resources:
        assert "data_steward/reports/*" in resource or "bots/*" in resource, (
            f"PutObject not scoped to data_steward/reports/* or bots/*: {resource!r}"
        )

    bedrock = _resources_for_s3_action(template, role, "bedrock:InvokeModel")
    # The EU inference profile and its foundation model, never a wildcard (#11052).
    assert bedrock and all(
        "inference-profile/eu.amazon.nova-lite-v1:0" in r
        or "foundation-model/amazon.nova-lite-v1:0" in r
        for r in bedrock
    )

    env = next(
        resource["Properties"]["Environment"]["Variables"]
        for logical_id, resource in template["Resources"].items()
        if resource.get("Type") == "AWS::Lambda::Function" and "DataStewardLambda" in logical_id
    )
    assert "data_steward/reports" in str(env["DATA_STEWARD_REPORTS_URI"])


# ---------------------------------------------------------------------------
# PlanBriefLambda (issue #10475)
# ---------------------------------------------------------------------------


def test_plan_brief_lambda_writes_only_under_plan_briefs() -> None:
    """Read-only on account data; PutObject only on plan_briefs/* and the alerts history."""
    template = _stack_template()
    role = _role_logical_id_for_lambda(template, "PlanBriefLambda")

    put_resources = _resources_for_s3_action(template, role, "s3:PutObject")
    assert put_resources, "Expected PlanBriefLambda to have an s3:PutObject grant"
    for resource in put_resources:
        assert "plan_briefs/*" in resource or _is_alerts_history_object(
            resource
        ), f"PutObject must be scoped to plan_briefs/* or the alerts history, got {resource!r}"

    assert _s3_actions_for_role(template, role) == {"s3:GetObject", "s3:PutObject", "s3:ListBucket"}
    assert _conditions_for_s3_action(template, role, "s3:ListBucket") == [
        _expected_prefix_condition(("accounts", WRITABLE_ACCOUNTS_PREFIX, "plans", "plan_verdicts"))
    ]


def test_plan_brief_lambda_reads_plans_from_s3() -> None:
    """load_plan reads PLANS_URI on AWS (#11159); PlanBriefLambda gets it, read-only (#10525)."""
    template = _stack_template()
    parts = _lambda_env(template, "PlanBriefLambda")["PLANS_URI"]["Fn::Join"][1]
    assert parts[0] == "s3://" and parts[-1] == "/plans"
    role = _role_logical_id_for_lambda(template, "PlanBriefLambda")
    writes = [str(r) for r in _resources_for_s3_action(template, role, "s3:PutObject")]
    assert not any("/plans/" in r or r.endswith("'/*']]}") for r in writes), writes


def test_plan_brief_monthly_rule_targets_the_lambda() -> None:
    template = _stack_template()
    rules = [
        resource["Properties"]
        for resource in template["Resources"].values()
        if resource.get("Type") == "AWS::Events::Rule"
        and any("PlanBriefLambda" in str(target.get("Arn")) for target in resource["Properties"].get("Targets", []))
    ]
    assert [rule["ScheduleExpression"] for rule in rules] == ["cron(0 8 1 * ? *)"]


def test_plan_brief_prefix_matches_backend_and_env() -> None:
    """Both the API and the scheduled Lambda point PLAN_BRIEFS_URI at the granted prefix."""
    from stacks.backend_lambda_stack import PLAN_BRIEFS_PREFIX

    # Parsed, not imported: the CDK test env has no backend runtime deps.
    store_path = _backend_common_dir().parent / "plan_brief" / "store.py"
    assert PLAN_BRIEFS_PREFIX == _fallback_string_literal(store_path, "PLAN_BRIEFS_DIRNAME")
    template = _stack_template()
    uris = [
        resource["Properties"]["Environment"]["Variables"].get("PLAN_BRIEFS_URI")
        for logical_id, resource in template["Resources"].items()
        if resource.get("Type") == "AWS::Lambda::Function"
        and ("PlanBriefLambda" in logical_id or logical_id.startswith("BackendLambda"))
    ]
    assert len(uris) == 2 and all(uris), uris
    for uri in uris:
        assert f"/{PLAN_BRIEFS_PREFIX}" in str(uri)


def test_plan_verdicts_prefix_matches_backend_and_env() -> None:
    """The API writes and the brief Lambda reads verdicts under one prefix (#12079)."""
    from stacks.backend_lambda_stack import PLAN_VERDICTS_PREFIX

    # Parsed, not imported: the CDK test env has no backend runtime deps.
    store_path = _backend_common_dir() / "plan_verdict.py"
    assert PLAN_VERDICTS_PREFIX == _fallback_string_literal(store_path, "PLAN_VERDICTS_DIRNAME")
    template = _stack_template()
    uris = [
        resource["Properties"]["Environment"]["Variables"].get("PLAN_VERDICTS_URI")
        for logical_id, resource in template["Resources"].items()
        if resource.get("Type") == "AWS::Lambda::Function"
        and ("PlanBriefLambda" in logical_id or logical_id.startswith("BackendLambda"))
    ]
    assert len(uris) == 2 and all(uris), uris
    for uri in uris:
        assert f"/{PLAN_VERDICTS_PREFIX}" in str(uri)


def test_plan_verdicts_grants_cover_the_store() -> None:
    """The API can write verdicts and the brief Lambda can read them (#12079).

    Both need ListBucket on the prefix: without it a missing <owner>.json is a
    403, which the store reads as unavailable, so no first verdict is saved.
    """
    from stacks.backend_lambda_stack import PLAN_VERDICTS_PREFIX

    def covers(resource: str) -> bool:
        # The data bucket's objects: all of them (…/*) or those under the prefix.
        return "PortfolioDataBucket" in resource and (
            resource.endswith("'/*']]}") or f"{PLAN_VERDICTS_PREFIX}/*" in resource
        )

    template = _stack_template()
    backend = _role_logical_id_for_lambda(template, "BackendLambda")
    brief = _role_logical_id_for_lambda(template, "PlanBriefLambda")
    assert any(covers(r) for r in _resources_for_s3_action(template, backend, "s3:PutObject"))
    for role in (backend, brief):
        assert any(covers(r) for r in _resources_for_s3_action(template, role, "s3:GetObject"))
        listed = str(_conditions_for_s3_action(template, role, "s3:ListBucket"))
        assert f"'{PLAN_VERDICTS_PREFIX}/*'" in listed, listed


def test_retirement_readiness_store_points_at_its_prefix() -> None:
    """The backend Lambda stores readiness runs in S3, not the read-only image (#10509)."""
    from stacks.backend_lambda_stack import RETIREMENT_READINESS_PREFIX

    # Parsed, not imported: the CDK test env has no backend runtime deps.
    history_path = _backend_common_dir().parent / "retirement" / "history.py"
    assert RETIREMENT_READINESS_PREFIX == _fallback_string_literal(history_path, "STORE_DIRNAME")
    uri = _lambda_env(_stack_template(), "BackendLambda")["RETIREMENT_READINESS_URI"]
    parts = uri["Fn::Join"][1]
    assert parts[0] == "s3://" and parts[-1] == f"/{RETIREMENT_READINESS_PREFIX}"


def test_plan_brief_lambda_can_read_only_its_recipient_parameter() -> None:
    template = _stack_template()
    role = _role_logical_id_for_lambda(template, "PlanBriefLambda")
    resources = _resources_for_s3_action(template, role, "ssm:GetParameter")
    assert len(resources) == 1
    assert "parameter/plan-brief-recipients" in resources[0]


def test_backend_lambda_can_read_and_write_plan_briefs() -> None:
    """POST /plan-brief/{owner}/run saves via S3 get/put under plan_briefs/ (no listing needed)."""
    template = _stack_template()
    role = _role_logical_id_for_lambda(template, "BackendLambda")
    for action in ("s3:GetObject", "s3:PutObject"):
        resources = _resources_for_s3_action(template, role, action)
        # Bucket-wide "<bucket>/*" (an Fn::Join ending in '/*') or an explicit plan_briefs/* grant.
        assert any(
            "'/*'" in r or "/plan_briefs/*" in r for r in resources
        ), f"{action} does not cover plan_briefs/: {resources}"


@pytest.mark.parametrize(("context", "expected"), [({}, "false"), ({"plan_brief_send_email": "true"}, "true")])
def test_plan_brief_email_is_a_context_switch(monkeypatch, context, expected) -> None:
    monkeypatch.delenv("PLAN_BRIEF_SEND_EMAIL", raising=False)
    os.environ.setdefault("JWT_SECRET", "test-secret")
    os.environ.setdefault("GOOGLE_CLIENT_ID", "test-client-id")
    app = App(context={"data_bucket": "unit-test-data-bucket", "app_env": "aws", **context})
    template = Template.from_stack(BackendLambdaStack(app, "PlanBriefEmailStack")).to_json()
    [env] = [
        resource["Properties"]["Environment"]["Variables"]
        for logical_id, resource in template["Resources"].items()
        if resource.get("Type") == "AWS::Lambda::Function" and "PlanBriefLambda" in logical_id
    ]
    assert env["PLAN_BRIEF_SEND_EMAIL"] == expected
    # The SES grant follows the same switch, so a send-disabled deploy cannot email (#10548).
    role = _role_logical_id_for_lambda(template, "PlanBriefLambda")
    assert bool(_resources_for_s3_action(template, role, "ses:SendEmail")) is (expected == "true")


def test_backend_lambda_gets_the_deploy_app_version(monkeypatch) -> None:
    """GET /health reports the deployed release, shown in the UI (#11029)."""
    monkeypatch.setenv("APP_VERSION", "v9.9.9 (abc1234)")
    assert _lambda_env(_stack_template(), "BackendLambda")["APP_VERSION"] == "v9.9.9 (abc1234)"
    monkeypatch.delenv("APP_VERSION")
    assert _lambda_env(_stack_template(), "BackendLambda")["APP_VERSION"] == "dev"


@pytest.mark.parametrize(
    ("env_var", "constant", "backend_file", "dirname_constant"),
    [
        ("PLANS_URI", "PLANS_PREFIX", ("common", "investment_plan.py"), "PLANS_DIRNAME"),
        (
            "DECISION_JOURNAL_URI",
            "DECISION_JOURNAL_PREFIX",
            ("decision_journal", "store.py"),
            "JOURNAL_DIRNAME",
        ),
        (
            "CONTRIBUTION_SCHEDULES_URI",
            "CONTRIBUTION_SCHEDULES_PREFIX",
            ("allowance_guardian", "schedule.py"),
            "SCHEDULES_DIRNAME",
        ),
    ],
)
def test_plans_and_decision_journal_live_in_s3(
    env_var, constant, backend_file, dirname_constant
) -> None:
    """The backend Lambda keeps plans, journals and schedules in S3, not /tmp/data (#11159, #10495).

    The URI points at the prefix the backend uses locally, GetObject/PutObject
    come from the bucket-wide grant, and ListBucket on the prefix lets owner
    discovery list it and makes a missing document a NoSuchKey (not a 403).
    """
    import stacks.backend_lambda_stack as stack_mod

    prefix = getattr(stack_mod, constant)
    # Parsed, not imported: the CDK test env has no backend runtime deps.
    source = _backend_common_dir().parent.joinpath(*backend_file)
    assert prefix == _fallback_string_literal(source, dirname_constant)

    template = _stack_template()
    parts = _lambda_env(template, "BackendLambda")[env_var]["Fn::Join"][1]
    assert parts[0] == "s3://" and parts[-1] == f"/{prefix}"

    role = _role_logical_id_for_lambda(template, "BackendLambda")
    for action in ("s3:GetObject", "s3:PutObject"):
        resources = _resources_for_s3_action(template, role, action)
        assert any("'/*'" in r for r in resources), (
            f"{action} does not cover {prefix}/: {resources}"
        )
    conditions = _conditions_for_s3_action(template, role, "s3:ListBucket")
    assert any(
        {prefix, f"{prefix}/*"} <= set(condition.get("StringLike", {}).get("s3:prefix", []))
        for condition in conditions
    ), f"BackendLambda s3:ListBucket must include {prefix}/"



# ---------------------------------------------------------------------------
# DecisionJournalLambda (issue #10525)
# ---------------------------------------------------------------------------


def test_decision_journal_lambda_env_points_at_its_stores() -> None:
    template = _stack_template()
    env = _lambda_env(template, "DecisionJournalLambda")
    for key, suffix in (
        ("PLANS_URI", "/plans"),
        ("DECISION_JOURNAL_URI", "/decision_journal"),
        ("BOTS_STORAGE_URI", "/bots"),
        ("TIMESERIES_CACHE_BASE", "/timeseries"),
    ):
        parts = env[key]["Fn::Join"][1]
        assert parts[0] == "s3://" and parts[-1] == suffix, key
    assert env["WRITABLE_ACCOUNTS_PREFIX"] == WRITABLE_ACCOUNTS_PREFIX
    assert env["APP_ENV"] == "aws"
    assert "DATA_BUCKET" in env and "JWT_SECRET" in env


def test_decision_journal_lambda_writes_only_journals_and_run_records() -> None:
    """PutObject on decision_journal/* and bots/* only: never plans/ (#10525)."""
    template = _stack_template()
    role = _role_logical_id_for_lambda(template, "DecisionJournalLambda")

    writes = sorted(str(r) for r in _resources_for_s3_action(template, role, "s3:PutObject"))
    assert len(writes) == 2, writes
    assert any("'/decision_journal/*']]}" in r for r in writes), writes
    assert any("'/bots/*']]}" in r for r in writes), writes
    assert not any("plans" in r for r in writes), writes
    assert _s3_actions_for_role(template, role) == {
        "s3:GetObject",
        "s3:HeadObject",
        "s3:PutObject",
        "s3:ListBucket",
    }


def test_decision_journal_lambda_reads_only_what_its_call_chain_reads() -> None:
    """GetObject on its stores and the timeseries cache; no bucket-wide read, no plan reads."""
    template = _stack_template()
    role = _role_logical_id_for_lambda(template, "DecisionJournalLambda")

    reads = [str(r) for r in _resources_for_s3_action(template, role, "s3:GetObject")]
    for prefix in ("decision_journal", WRITABLE_ACCOUNTS_PREFIX, "bots", "timeseries"):
        assert any(f"'/{prefix}/*']]}}" in r for r in reads), (prefix, reads)
    assert len(reads) == 4, reads
    assert not any(r.endswith("'/*']]}") for r in reads), reads

    conditions = _conditions_for_s3_action(template, role, "s3:ListBucket")
    assert _expected_prefix_condition(DECISION_JOURNAL_LIST_PREFIXES) in conditions
    assert {"StringLike": {"s3:prefix": ["timeseries", "timeseries/*"]}} in conditions
    assert len(conditions) == 2, conditions


def test_decision_journal_runs_daily_at_three_utc() -> None:
    """Matches DecisionJournalBot.default_schedule (backend/decision_journal/bot.py)."""
    template = _stack_template()
    rules = [
        resource["Properties"]
        for resource in template["Resources"].values()
        if resource.get("Type") == "AWS::Events::Rule"
        and any(
            "DecisionJournalLambda" in str(target.get("Arn"))
            for target in resource["Properties"].get("Targets", [])
        )
    ]
    assert [rule["ScheduleExpression"] for rule in rules] == ["cron(0 3 * * ? *)"]


# ---------------------------------------------------------------------------
# RetirementReadinessLambda (issue #10510)
# ---------------------------------------------------------------------------


def test_retirement_readiness_lambda_env_points_at_its_stores() -> None:
    template = _stack_template()
    env = _lambda_env(template, "RetirementReadinessLambda")
    for key, suffix in (
        ("PLANS_URI", "/plans"),
        ("RETIREMENT_READINESS_URI", "/retirement_readiness"),
        ("BOTS_STORAGE_URI", "/bots"),
        ("TIMESERIES_CACHE_BASE", "/timeseries"),
    ):
        parts = env[key]["Fn::Join"][1]
        assert parts[0] == "s3://" and parts[-1] == suffix, key
    assert env["APP_ENV"] == "aws"
    assert "DATA_BUCKET" in env and "JWT_SECRET" in env
    # No MCP server: the narrative is the deterministic template (retirement/agent.py:_default_llm).
    assert "MCP_SERVER_URL" not in env


def test_retirement_readiness_lambda_writes_only_its_reports_and_run_records() -> None:
    """PutObject on retirement_readiness/* and bots/* only: never plans, profiles or accounts (#10510)."""
    template = _stack_template()
    role = _role_logical_id_for_lambda(template, "RetirementReadinessLambda")

    writes = sorted(str(r) for r in _resources_for_s3_action(template, role, "s3:PutObject"))
    assert len(writes) == 2, writes
    assert any("'/retirement_readiness/*']]}" in r for r in writes), writes
    assert any("'/bots/*']]}" in r for r in writes), writes
    assert _s3_actions_for_role(template, role) == {
        "s3:GetObject",
        "s3:HeadObject",
        "s3:PutObject",
        "s3:ListBucket",
    }
    conditions = _conditions_for_s3_action(template, role, "s3:ListBucket")
    assert _expected_prefix_condition(RETIREMENT_READINESS_LIST_PREFIXES) in conditions
    assert {"StringLike": {"s3:prefix": ["timeseries", "timeseries/*"]}} in conditions
    assert len(conditions) == 2, conditions
    # No Bedrock or MCP invoke: the scheduled run has no narrative model.
    actions = [
        action
        for resource in template["Resources"].values()
        if resource.get("Type") == "AWS::IAM::Policy" and {"Ref": role} in resource["Properties"].get("Roles", [])
        for statement in resource["Properties"]["PolicyDocument"]["Statement"]
        for action in (
            [statement["Action"]] if isinstance(statement.get("Action"), str) else statement.get("Action", [])
        )
    ]
    assert not [a for a in actions if a.startswith(("bedrock:", "lambda:"))], actions


def test_retirement_readiness_runs_quarterly() -> None:
    """Matches backend.retirement.bot.QUARTERLY: 09:00 UTC on 1 Jan, Apr, Jul and Oct."""
    template = _stack_template()
    rules = [
        resource["Properties"]
        for resource in template["Resources"].values()
        if resource.get("Type") == "AWS::Events::Rule"
        and any(
            "RetirementReadinessLambda" in str(target.get("Arn"))
            for target in resource["Properties"].get("Targets", [])
        )
    ]
    assert [rule["ScheduleExpression"] for rule in rules] == ["cron(0 9 1 1,4,7,10 ? *)"]


# ---------------------------------------------------------------------------
# AllowanceGuardianLambda (issue #10495)
# ---------------------------------------------------------------------------


def test_allowance_guardian_lambda_env_points_at_its_stores() -> None:
    template = _stack_template()
    env = _lambda_env(template, "AllowanceGuardianLambda")
    for key, suffix in (
        ("CONTRIBUTION_SCHEDULES_URI", "/contribution_schedules"),
        ("BOTS_STORAGE_URI", "/bots"),
    ):
        parts = env[key]["Fn::Join"][1]
        assert parts[0] == "s3://" and parts[-1] == suffix, key
    assert env["WRITABLE_ACCOUNTS_PREFIX"] == WRITABLE_ACCOUNTS_PREFIX
    assert env["APP_ENV"] == "aws"
    assert "DATA_BUCKET" in env and "JWT_SECRET" in env
    # No MCP server: the bot never asks for explanations (report.run without explain).
    assert "MCP_SERVER_URL" not in env


def test_allowance_guardian_lambda_writes_only_run_records() -> None:
    """PutObject on bots/* only: never schedules, transactions or accounts (#10495)."""
    template = _stack_template()
    role = _role_logical_id_for_lambda(template, "AllowanceGuardianLambda")

    writes = [str(r) for r in _resources_for_s3_action(template, role, "s3:PutObject")]
    assert len(writes) == 1 and "'/bots/*']]}" in writes[0], writes
    assert _s3_actions_for_role(template, role) == {"s3:GetObject", "s3:PutObject", "s3:ListBucket"}


def test_allowance_guardian_lambda_reads_only_what_its_call_chain_reads() -> None:
    """GetObject on person.json, schedules, writable accounts and bots/; no bucket-wide read."""
    template = _stack_template()
    role = _role_logical_id_for_lambda(template, "AllowanceGuardianLambda")

    reads = [str(r) for r in _resources_for_s3_action(template, role, "s3:GetObject")]
    for suffix in (
        "/accounts/*/person.json",
        "/contribution_schedules/*",
        f"/{WRITABLE_ACCOUNTS_PREFIX}/*",
        "/bots/*",
    ):
        assert any(f"'{suffix}']]}}" in r for r in reads), (suffix, reads)
    assert len(reads) == 4, reads
    assert not any(r.endswith("'/*']]}") for r in reads), reads
    assert not any("timeseries" in r for r in reads), reads

    conditions = _conditions_for_s3_action(template, role, "s3:ListBucket")
    assert conditions == [_expected_prefix_condition(ALLOWANCE_GUARDIAN_LIST_PREFIXES)], conditions


def test_allowance_guardian_lambda_has_no_model_or_invoke_grants() -> None:
    template = _stack_template()
    role = _role_logical_id_for_lambda(template, "AllowanceGuardianLambda")
    actions = [
        action
        for resource in template["Resources"].values()
        if resource.get("Type") == "AWS::IAM::Policy"
        and {"Ref": role} in resource["Properties"].get("Roles", [])
        for statement in resource["Properties"]["PolicyDocument"]["Statement"]
        for action in (
            [statement["Action"]]
            if isinstance(statement.get("Action"), str)
            else statement.get("Action", [])
        )
    ]
    assert not [a for a in actions if a.startswith(("bedrock:", "lambda:"))], actions


def test_allowance_guardian_runs_monthly_at_four_utc() -> None:
    """Matches backend.allowance_guardian.bot.MONTHLY: 04:00 UTC on the 1st."""
    template = _stack_template()
    rules = [
        resource["Properties"]
        for resource in template["Resources"].values()
        if resource.get("Type") == "AWS::Events::Rule"
        and any(
            "AllowanceGuardianLambda" in str(target.get("Arn"))
            for target in resource["Properties"].get("Targets", [])
        )
    ]
    assert [rule["ScheduleExpression"] for rule in rules] == ["cron(0 4 1 * ? *)"]


# ---------------------------------------------------------------------------
# Goals and goal history (issue #11292)
# ---------------------------------------------------------------------------

_GOALS_ENV_VARS = {
    "GOALS_STORAGE_URI": "/goals/goals.json",
    "GOAL_HISTORY_STORAGE_URI": "/goals/goal_history.json",
}


def _s3_statements_for_role(template: dict, role_logical_id: str) -> list[dict]:
    """Every inline policy statement attached to ``role_logical_id`` that grants an s3: action."""
    statements: list[dict] = []
    for resource in template["Resources"].values():
        if resource.get("Type") != "AWS::IAM::Policy":
            continue
        roles = resource.get("Properties", {}).get("Roles", [])
        if role_logical_id not in {r.get("Ref") for r in roles if isinstance(r, dict)}:
            continue
        for statement in resource["Properties"]["PolicyDocument"].get("Statement", []):
            actions = statement.get("Action", [])
            actions = [actions] if isinstance(actions, str) else actions
            if any(a.startswith("s3:") for a in actions):
                statements.append(statement)
    return statements


def _mentions_goals_prefix(value: object) -> bool:
    return "/goals/" in str(value) or "'goals" in str(value)


def test_backend_lambda_goals_env_points_at_goals_objects() -> None:
    """Both goals stores are single S3 objects under goals/ in the data bucket (#11292).

    backend/common/goals.py passes each URI to get_storage, which treats an
    s3:// URI as one object key, so each must name a .json key, not a prefix.
    """
    template = _stack_template()
    env = _lambda_env(template, "BackendLambda")
    bucket_ref = env["DATA_BUCKET"]
    for key, suffix in _GOALS_ENV_VARS.items():
        assert env[key] == {"Fn::Join": ["", ["s3://", bucket_ref, suffix]]}, key


def test_goals_env_vars_are_set_only_on_the_backend_lambda() -> None:
    """Only BackendLambda serves the /goals and /trail routes; no job Lambda imports goals."""
    template = _stack_template()
    for logical_id, resource in template["Resources"].items():
        if resource.get("Type") != "AWS::Lambda::Function" or "BackendLambda" in logical_id:
            continue
        variables = resource["Properties"].get("Environment", {}).get("Variables", {})
        assert not set(_GOALS_ENV_VARS) & set(variables), logical_id


def test_backend_lambda_goals_grant_is_exactly_get_and_put_on_goals_objects() -> None:
    """One object statement: GetObject + PutObject on goals/*, unconditioned (#11292).

    S3JSONStorage.load/load_existing (get_object) and .save (put_object) are
    the only object calls the goals stores make, so no DeleteObject reaches
    goals/. ListBucket on the goals prefix comes from the backend list
    prefixes (#11299) so a missing goals.json is a NoSuchKey, not a 403.
    """
    template = _stack_template()
    role = _role_logical_id_for_lambda(template, "BackendLambda")

    goals_statements = [
        statement
        for statement in _s3_statements_for_role(template, role)
        if _mentions_goals_prefix(statement.get("Resource"))
    ]
    assert len(goals_statements) == 1, goals_statements
    statement = goals_statements[0]
    assert statement["Effect"] == "Allow"
    assert sorted(statement["Action"]) == ["s3:GetObject", "s3:PutObject"]
    assert "Condition" not in statement
    resource = statement["Resource"]
    assert isinstance(resource, dict), resource
    assert str(resource).endswith("'/goals/*']]}"), resource

    delete_resources = _resources_for_s3_action(template, role, "s3:DeleteObject")
    assert not any(_mentions_goals_prefix(r) for r in delete_resources), delete_resources
    list_conditions = _conditions_for_s3_action(template, role, "s3:ListBucket")
    list_prefixes = [
        prefix
        for condition in list_conditions
        for prefix in condition.get("StringLike", {}).get("s3:prefix", [])
    ]
    assert {"goals", "goals/*"} <= set(list_prefixes), list_prefixes


def test_no_other_lambda_role_is_granted_goals_objects() -> None:
    """The goals grant is the backend's alone; job Lambdas never touch goals/ (#11292)."""
    template = _stack_template()
    backend_role = _role_logical_id_for_lambda(template, "BackendLambda")
    for logical_id, resource in template["Resources"].items():
        if resource.get("Type") != "AWS::Lambda::Function":
            continue
        role_att = resource.get("Properties", {}).get("Role", {}).get("Fn::GetAtt")
        if not role_att or role_att[0] == backend_role:
            continue
        for statement in _s3_statements_for_role(template, role_att[0]):
            assert not _mentions_goals_prefix(statement.get("Resource")), (logical_id, statement)


@pytest.mark.parametrize(
    "fragment",
    (
        "BackendLambda",
        "McpServerLambda",
        "PriceRefreshLambda",
        "TradingAgentLambda",
        "TrendWatchLambda",
        "PensionReportLambda",
        "BotsDigestLambda",
        "PlanBriefLambda",
        "RetirementReadinessLambda",
        "AllowanceGuardianLambda",
    ),
)
def test_account_reading_lambdas_can_list_and_read_writable_accounts(fragment: str) -> None:
    """S3DataProvider overlays writable-accounts/ on every owner and account read (#11560)."""
    template = _stack_template()
    role = _role_logical_id_for_lambda(template, fragment)

    prefixes = [
        prefix
        for condition in _conditions_for_s3_action(template, role, "s3:ListBucket")
        for prefix in condition["StringLike"]["s3:prefix"]
    ]
    assert f"{WRITABLE_ACCOUNTS_PREFIX}/*" in prefixes
    readable = [str(resource) for resource in _resources_for_s3_action(template, role, "s3:GetObject")]
    # Either the writable prefix itself or the bucket-wide read grant.
    assert any(WRITABLE_ACCOUNTS_PREFIX in resource or "'/*'" in resource for resource in readable)
