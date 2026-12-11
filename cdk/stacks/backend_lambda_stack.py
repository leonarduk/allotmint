import json
import os
from collections.abc import Sequence

from aws_cdk import (
    CfnOutput,
    CfnParameter,
    Duration,
    Fn,
    RemovalPolicy,
    Stack,
    triggers,
)
from aws_cdk import aws_apigatewayv2 as apigwv2
from aws_cdk import aws_apigatewayv2_authorizers as apigwv2_authorizers
from aws_cdk import aws_apigatewayv2_integrations as apigwv2_integrations
from aws_cdk import aws_budgets as budgets
from aws_cdk import aws_cloudwatch as cloudwatch
from aws_cdk import aws_cloudwatch_actions as cloudwatch_actions
from aws_cdk import aws_events as events
from aws_cdk import aws_events_targets as targets
from aws_cdk import aws_iam as iam
from aws_cdk import aws_lambda as _lambda
from aws_cdk import aws_logs as logs
from aws_cdk import aws_s3 as s3
from aws_cdk import aws_sns as sns
from aws_cdk import aws_sns_subscriptions as sns_subscriptions
from constructs import Construct

from stacks._paths import resolve_app_root
from stacks.data_sync import DEFAULT_DATA_SYNC_REPO, DataSync
from stacks.exports import BACKEND_API_URL_EXPORT
from stacks.mcp_server_secrets import McpServerSecrets
from stacks.moneyhub_token_store import MoneyhubTokenStore

# S3 prefix (relative to the data bucket) under which per-owner writable account
# documents are persisted. Kept in sync with
# ``backend.common.data_providers.WRITABLE_ACCOUNTS_PREFIX`` via the
# ``WRITABLE_ACCOUNTS_PREFIX`` Lambda environment variable below. Deliberately
# distinct from the read-only ``accounts/`` demo prefix (issue #4275).
WRITABLE_ACCOUNTS_PREFIX = "writable-accounts"

# S3 prefix (relative to the data bucket) under which auto-created instrument
# metadata is persisted when the local filesystem is read-only (Lambda).
# Kept in sync with the default in
# ``backend.common.instruments._s3_location()`` via the ``METADATA_PREFIX``
# Lambda environment variable below (issue #4930).
METADATA_PREFIX = "instruments"

# Entry point of the allotmint-pro MCP server inside the shared Lambda image:
# backend/Dockerfile.lambda installs the pinned allotmint-pro wheel (with its
# mcp and mangum dependencies), so the MCP Lambda reuses that image (#11052).
MCP_SERVER_HANDLER = "allotmint_pro.mcp_server.lambda_handler.handler"

# Bedrock model for the chat tool-calling loop (backend/chat/bedrock_agent.py)
# and the agents that share it. In eu-west-1 Bedrock rejects Nova Lite
# on-demand by bare model ID ("amazon.nova-lite-v1:0") and requires this EU
# cross-region inference profile. Overridable via the ``bedrock_model_id``
# CDK context or the BEDROCK_MODEL_ID env var.
DEFAULT_BEDROCK_MODEL_ID = "eu.amazon.nova-lite-v1:0"

# Regions the eu.amazon.nova-lite-v1:0 profile can route to, per
# https://docs.aws.amazon.com/bedrock/latest/userguide/cross-region-inference.html.
# Update if the default profile changes.
EU_NOVA_LITE_DESTINATION_REGIONS = (
    "eu-west-1",
    "eu-west-3",
    "eu-central-1",
    "eu-north-1",
    "eu-south-1",
)


def _bedrock_invoke_resources(
    *,
    region: str,
    account: str,
    model_id: str,
    destination_regions: Sequence[str] | None = None,
) -> tuple[list[str], list[str]]:
    """Return (profile_resources, foundation_model_resources) for a Bedrock grant.

    A cross-region inference-profile ID (``eu.``/``us.``/``apac.`` prefix) needs
    permission on the profile and on the underlying foundation model in every
    region the profile can route to; a bare model ID needs only its own
    region's foundation-model ARN. ``destination_regions`` defaults to the EU
    profile's regions and must be given for any other profile.
    """
    if model_id.startswith(("eu.", "us.", "apac.")):
        if destination_regions is None:
            if not model_id.startswith("eu."):
                # Granting a us./apac. profile the EU regions would under-grant
                # silently; fail the synth instead.
                raise ValueError(
                    f"No destination regions configured for Bedrock profile {model_id!r}; "
                    "pass destination_regions for non-EU profiles"
                )
            destination_regions = EU_NOVA_LITE_DESTINATION_REGIONS
        base_model_id = model_id.split(".", 1)[1]
        return (
            [f"arn:aws:bedrock:{region}:{account}:inference-profile/{model_id}"],
            [
                f"arn:aws:bedrock:{dest}::foundation-model/{base_model_id}"
                for dest in destination_regions
            ],
        )
    return [], [f"arn:aws:bedrock:{region}::foundation-model/{model_id}"]


# S3 prefix (relative to the data bucket) holding each user's saved chat
# conversation and the ones archived by "New chat" (backend/common/
# chat_history.py, #8870). They hold portfolio details, so they expire
# CHAT_HISTORY_RETENTION_DAYS after their last save, and the superseded
# versions every save leaves in this versioned bucket expire after
# CHAT_HISTORY_NONCURRENT_DAYS, so "Delete my chat history" leaves nothing
# behind for long. The repo owner agreed these privacy decisions before #8870
# was implemented: 90-day retention, "New chat" archives rather than deletes,
# and a separate "Delete history" control. Change them only with the same
# sign-off.
CHAT_HISTORY_PREFIX = "chat"
# Saved plan-drift briefs (#10475): the plan brief Lambda's only write prefix.
PLAN_BRIEFS_PREFIX = "plan_briefs"
# Stored retirement-plan verdicts, one <owner>.json each (#12079,
# backend/common/plan_verdict.py). The backend Lambda writes them on Dashboard
# loads (bucket-wide Get/PutObject); the plan brief Lambda only reads them
# (bucket-wide read grant). Both have ListBucket on the prefix so a missing
# <owner>.json reads as missing, not denied. Without PLAN_VERDICTS_URI they
# would go to the per-container /tmp/data and be lost on the next cold start.
PLAN_VERDICTS_PREFIX = "plan_verdicts"
# Stored retirement readiness runs (#10484, backend/retirement/history.py),
# one JSON document per owner. Covered by the backend Lambda's bucket-wide
# Get/PutObject grant and the quarterly RetirementReadinessLambda's put_prefix
# (#10510); without RETIREMENT_READINESS_URI the store falls back to the
# read-only image and nothing is ever kept (#10509).
RETIREMENT_READINESS_PREFIX = "retirement_readiness"
# Investment plans and decision-journal entries, one <owner>.json each (#11159,
# backend/common/owner_documents.py). The Lambda's data_root is the empty,
# per-container /tmp/data, so without PLANS_URI / DECISION_JOURNAL_URI a saved
# plan or journal entry is lost on the next cold start.
PLANS_PREFIX = "plans"
DECISION_JOURNAL_PREFIX = "decision_journal"
# Contribution schedules, one <owner>.json each (#10495,
# backend/allowance_guardian/schedule.py, OwnerDocumentStore). Without
# CONTRIBUTION_SCHEDULES_URI a saved schedule lives in the per-container
# /tmp/data and is lost on the next cold start, and the scheduled
# AllowanceGuardianLambda never sees it.
CONTRIBUTION_SCHEDULES_PREFIX = "contribution_schedules"
# Savings goals and their recorded progress (backend/common/goals.py). Each
# store is ONE JSON object (get_storage treats an s3:// URI as an object key,
# not a prefix), so GOALS_STORAGE_URI / GOAL_HISTORY_STORAGE_URI name these keys.
# Without them both stores default to file:///var/task/data/*.json on the
# read-only image and no goal survives (#11292).
GOALS_PREFIX = "goals"
GOALS_KEY = f"{GOALS_PREFIX}/goals.json"
GOAL_HISTORY_KEY = f"{GOALS_PREFIX}/goal_history.json"
# Per-user "last visit" records for the since-last-visit digest, one
# <email-hash>.json each (#11195, backend/common/last_visit.py). Must match
# backend.common.last_visit.S3_PREFIX, its fallback when LAST_VISIT_STORAGE_URI
# is unset.
LAST_VISIT_PREFIX = "last_visit"
CHAT_HISTORY_RETENTION_DAYS = 90
CHAT_HISTORY_NONCURRENT_DAYS = 1

# Bot run records and per-bot settings for the Bots page (#10477,
# backend/bots/store.py). Every scheduled job Lambda writes its own run record
# here; the backend Lambda reads them and writes settings.
BOTS_PREFIX = "bots"

# The recent-alerts history document (#10802, backend/common/alerts.py
# _history_uri): with ALERTS_HISTORY_URI unset, every publish_alert /
# publish_sns_alert reads and rewrites s3://$DATA_BUCKET/<this key>. Lambdas
# that publish alerts but whose PutObject is otherwise prefix-scoped get
# PutObject on this single object only (#10831). Must match
# backend.common.alerts._S3_KEY.
ALERTS_HISTORY_KEY = "alerts/recent_alerts.json"

# Where DataStewardLambda saves its run reports (backend/data_steward/store.py,
# via DATA_STEWARD_REPORTS_URI) and the only prefix it may write to (#10471).
DATA_STEWARD_REPORTS_PREFIX = "data_steward/reports"

# API Gateway access-log format for the backend HTTP API's default stage.
# Deliberately logs claims/status/source IP only — never the raw bearer
# token or Authorization header — so no credentials land in the logs.
# Applied to the default stage in BackendLambdaStack.__init__ (issue #4255, #4738).
ACCESS_LOG_FORMAT = json.dumps(
    {
        "requestId": "$context.requestId",
        "routeKey": "$context.routeKey",
        "path": "$context.path",
        "httpMethod": "$context.httpMethod",
        "status": "$context.status",
        "errorMessage": "$context.error.message",
        "authorizerError": "$context.authorizer.error",
        "integrationStatus": "$context.integrationStatus",
        "responseLatency": "$context.responseLatency",
        "sourceIp": "$context.identity.sourceIp",
    }
)


class BackendLambdaStack(Stack):
    """CDK stack that builds and deploys the backend Lambda."""

    @staticmethod
    def _lambda_log_group(scope: Construct, construct_id: str) -> logs.LogGroup:
        """Create the Lambda log group with the stack's standard retention policy."""

        return logs.LogGroup(
            scope,
            construct_id,
            retention=logs.RetentionDays.ONE_WEEK,
            removal_policy=RemovalPolicy.DESTROY,
        )

    @staticmethod
    def _grant_bucket_access(
        fn: _lambda.DockerImageFunction,
        *,
        bucket: s3.IBucket | None = None,
        bucket_name: str | None = None,
        allow_read: bool,
        allow_put: bool,
        allow_list: bool,
        list_prefix: str | Sequence[str] | None = None,
        put_prefix: str | Sequence[str] | None = None,
    ) -> None:
        """Grant the minimum required S3 actions for a Lambda function.

        Accepts either a CDK ``bucket`` construct or a plain ``bucket_name`` string
        (useful in unit tests that don't synthesise a full stack).

        ``allow_list`` controls ``s3:ListBucket`` on the bucket ARN while
        ``allow_read`` scopes ``s3:GetObject`` to ``/*``. ``allow_put`` scopes
        ``s3:PutObject`` to ``/*`` by default; pass ``put_prefix`` to instead
        scope the write grant to specific prefix(es) (e.g. the Lambda's own
        snapshot path) for least privilege. ``put_prefix`` is independent of
        ``list_prefix`` — a caller may need to list one set of prefixes but
        write only to a narrower one (issue #5013).

        A literal ``""`` entry in ``list_prefix`` is treated as an explicit
        request for root-level ``s3:ListBucket`` access (e.g.
        ``list_objects_v2(Prefix="", Delimiter="/")``, as used by the Data
        Explorer's root tree view). It contributes only the exact ``""``
        value to the ``StringLike`` condition on ``s3:prefix`` — never a
        ``"/*"`` wildcard variant — so it authorizes only that literal empty
        prefix, not recursive/bucket-wide listing (issue #6110). Whitespace
        or ``"/"``-only entries are still stripped and ignored, same as
        before; only an exact ``""`` string opts in to the root grant.
        """

        if bucket is None and bucket_name is None:
            raise ValueError("Provide either bucket or bucket_name")
        if bucket is not None and bucket_name is not None:
            raise ValueError("Provide either bucket or bucket_name, not both")

        if not any((allow_read, allow_put, allow_list)):
            raise ValueError(
                "_grant_bucket_access called with no permissions enabled — this is a no-op. "
                "Pass at least one of allow_read, allow_put, or allow_list as True."
            )

        if bucket is not None:
            object_arn: str = bucket.arn_for_objects("*")
            bucket_arn: str = bucket.bucket_arn
        else:
            object_arn = f"arn:aws:s3:::{bucket_name}/*"
            bucket_arn = f"arn:aws:s3:::{bucket_name}"

        if allow_read:
            fn.add_to_role_policy(
                iam.PolicyStatement(
                    actions=["s3:GetObject"],
                    resources=[object_arn],
                )
            )

        if allow_put:
            if put_prefix is not None:
                raw_put_prefixes = [put_prefix] if isinstance(put_prefix, str) else list(put_prefix)
                normalized_put_prefixes = [prefix.strip().strip("/") for prefix in raw_put_prefixes]
                normalized_put_prefixes = [prefix for prefix in normalized_put_prefixes if prefix]
                if not normalized_put_prefixes:
                    raise ValueError("put_prefix, if provided, must contain a non-empty prefix")
                if bucket is not None:
                    put_resources = [
                        bucket.arn_for_objects(f"{prefix}/*") for prefix in normalized_put_prefixes
                    ]
                else:
                    put_resources = [
                        f"arn:aws:s3:::{bucket_name}/{prefix}/*"
                        for prefix in normalized_put_prefixes
                    ]
            else:
                put_resources = [object_arn]
            fn.add_to_role_policy(
                iam.PolicyStatement(
                    actions=["s3:PutObject"],
                    resources=put_resources,
                )
            )

        if allow_list:
            raw_prefixes: list[str]
            if isinstance(list_prefix, str):
                raw_prefixes = [list_prefix]
            elif list_prefix is None:
                raw_prefixes = []
            else:
                raw_prefixes = list(list_prefix)

            # A literal "" entry explicitly requests root-level ListBucket
            # (e.g. the Data Explorer's list_objects_v2(Prefix="") root tree
            # view — issue #6110). It is intentionally kept separate from the
            # generic strip/filter below so it survives normalization instead
            # of being silently dropped as "empty".
            include_root = "" in raw_prefixes

            normalized_prefixes = [prefix.strip().strip("/") for prefix in raw_prefixes if prefix != ""]
            normalized_prefixes = [prefix for prefix in normalized_prefixes if prefix]
            if not normalized_prefixes and not include_root:
                raise ValueError("list_prefix is required when allow_list=True")

            prefix_conditions: list[str] = []
            if include_root:
                # Only the exact empty prefix — never "/*" — so this grants
                # solely the root, non-recursive listing, not bucket-wide
                # access.
                prefix_conditions.append("")
            for prefix in normalized_prefixes:
                prefix_conditions.append(prefix)
                prefix_conditions.append(f"{prefix}/*")
            fn.add_to_role_policy(
                iam.PolicyStatement(
                    actions=["s3:ListBucket"],
                    resources=[bucket_arn],
                    conditions={"StringLike": {"s3:prefix": prefix_conditions}},
                )
            )

    @staticmethod
    def _grant_timeseries_cache_access(
        fn: _lambda.DockerImageFunction,
        *,
        bucket: s3.IBucket,
        allow_put: bool,
    ) -> None:
        """Grant S3 permissions required by the Lambda timeseries parquet cache.

        In AWS IAM, HeadObject is authorized by the s3:GetObject action (there
        is no separate s3:HeadObject action in the S3 IAM namespace), so a
        single s3:GetObject grant covers both parquet reads and cache-existence
        checks via boto3 head_object.
        """

        actions = ["s3:GetObject", "s3:HeadObject"]
        if allow_put:
            actions.append("s3:PutObject")

        fn.add_to_role_policy(
            iam.PolicyStatement(
                actions=actions,
                resources=[bucket.arn_for_objects("timeseries/*")],
            )
        )
        fn.add_to_role_policy(
            iam.PolicyStatement(
                actions=["s3:ListBucket"],
                resources=[bucket.bucket_arn],
                conditions={"StringLike": {"s3:prefix": ["timeseries", "timeseries/*"]}},
            )
        )

    @staticmethod
    def _grant_alerts_history_write(fn: _lambda.DockerImageFunction, *, bucket: s3.IBucket) -> None:
        """Let a Lambda that publishes alerts persist them (#10802, #10831).

        PutObject on the one alerts history object, not alerts/*: that prefix
        also holds alert settings, push subscriptions and price triggers. The
        matching GetObject comes from the caller's bucket-wide read grant.
        """

        fn.add_to_role_policy(
            iam.PolicyStatement(
                actions=["s3:PutObject"],
                resources=[bucket.arn_for_objects(ALERTS_HISTORY_KEY)],
            )
        )

    @staticmethod
    def _grant_account_delete(fn: _lambda.DockerImageFunction, *, bucket: s3.IBucket) -> None:
        """Let the API remove accounts and household users (#11615), under writable-accounts/ only.

        Used by ``routes/transactions.py:delete_account`` and ``delete_owner``
        through ``S3AccountsStore.delete_document`` / ``delete_owner``. The
        matching Get, Put and ListBucket come from the grants above.
        """

        fn.add_to_role_policy(
            iam.PolicyStatement(
                actions=["s3:DeleteObject"],
                resources=[bucket.arn_for_objects(f"{WRITABLE_ACCOUNTS_PREFIX}/*")],
            )
        )

    @staticmethod
    def _grant_chat_history_access(fn: _lambda.DockerImageFunction, *, bucket: s3.IBucket) -> None:
        """Grant the saved-chat store (#8870) its object and list access, on chat/ only.

        The only other DeleteObject is :meth:`_grant_account_delete`. ListBucket serves "Delete my
        chat history" (listing a user's archive) and makes a missing
        conversation a 404 rather than a 403.
        """

        fn.add_to_role_policy(
            iam.PolicyStatement(
                actions=["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
                resources=[bucket.arn_for_objects(f"{CHAT_HISTORY_PREFIX}/*")],
            )
        )
        fn.add_to_role_policy(
            iam.PolicyStatement(
                actions=["s3:ListBucket"],
                resources=[bucket.bucket_arn],
                conditions={
                    "StringLike": {
                        "s3:prefix": [CHAT_HISTORY_PREFIX, f"{CHAT_HISTORY_PREFIX}/*"]
                    }
                },
            )
        )

    @staticmethod
    def _grant_goals_access(fn: _lambda.DockerImageFunction, *, bucket: s3.IBucket) -> None:
        """Get/Put on goals/* only, for the goals and goal-history stores (#11292).

        Audited (backend/common/goals.py builds both stores with get_storage →
        storage.py:S3JSONStorage):
        - s3:GetObject: S3JSONStorage.load (get_object), via goals.py:_load_raw
          (load_goals, save_goals, add_goal, delete_goal, load_all_goals) and
          goals.py:_load_history_raw (load_goal_history, record_goal_amount,
          rename_goal_history, delete_goal_history). Callers:
          routes/goals.py (every /goals route) and quests/trail.py:
          _build_once_tasks / get_tasks → load_goals (/trail routes).
        - s3:PutObject: S3JSONStorage.save (put_object), via goals.py:_save_raw
          (save_goals, add_goal, delete_goal), and S3JSONStorage.save_if_match
          (put_object with IfMatch/IfNoneMatch, #11291) via
          goals.py:_update_history in record_goal_amount, rename_goal_history
          and delete_goal_history. A conditional put needs no action beyond
          s3:PutObject (the s3:if-match/s3:if-none-match condition keys only
          restrict it), and that history read is the same s3:GetObject.
        s3:ListBucket on goals/ is granted through the backend's
        lambda_list_prefixes (not here): the write paths read with
        S3JSONStorage.load_existing (#11299), which treats only NoSuchKey as
        "not yet saved"; without ListBucket a missing goals.json is a 403 and
        the first goal write would fail.
        No DeleteObject: deleting a goal rewrites the JSON object.
        """

        fn.add_to_role_policy(
            iam.PolicyStatement(
                actions=["s3:GetObject", "s3:PutObject"],
                resources=[bucket.arn_for_objects(f"{GOALS_PREFIX}/*")],
            )
        )

    def _add_data_steward_lambda(
        self,
        *,
        project_root,
        data_bucket: s3.Bucket,
        env: str,
        data_branch: str,
        data_repo: str | None,
        jwt_secret: str,
        mcp_server: _lambda.IFunction | None = None,
        mcp_server_url: str | None = None,
    ) -> _lambda.DockerImageFunction:
        """Nightly data steward run (#10471), after the 00:00 price refresh.

        The steward reads everything through the allotmint-pro MCP server
        (read-only tool allowlist, backend/chat/tool_switches.py) and only
        writes its own report and bot run record, so this role reads the data
        bucket and may put objects under data_steward/reports/ and bots/ only:
        no ListBucket, no other writes, no deletes. Audited:
        lambda_api/data_steward.lambda_handler → bots.runner.handle_lambda_event
        (run record under BOTS_STORAGE_URI) → data_steward/bot.py →
        service.run_and_save → store.save_report (S3JSONStorage.put_object to
        DATA_STEWARD_REPORTS_URI/<date>.json and latest.json).

        ``mcp_server`` / ``mcp_server_url`` are this stack's McpServerLambda and
        its Function URL (#11052); without them the ``mcp_server_url`` context /
        env var is used, and if that is unset too each run saves an error report
        saying so. The Function URL uses AWS_IAM auth, so the steward is granted
        invoke on the MCP function. Bedrock access is scoped to the configured
        BEDROCK_MODEL_ID.
        """

        bucket_name = data_bucket.bucket_name
        mcp_server_url = (
            mcp_server_url
            or self.node.try_get_context("mcp_server_url")
            or os.getenv("MCP_SERVER_URL", "")
        )
        mcp_function_arn = self.node.try_get_context("mcp_server_function_arn") or os.getenv(
            "MCP_SERVER_FUNCTION_ARN", ""
        )
        bedrock_model_id = self._bedrock_model_id()
        steward_env = {
            "APP_ENV": env,
            "DATA_BUCKET": bucket_name,
            "DATA_BRANCH": data_branch,
            "TIMESERIES_CACHE_BASE": f"s3://{bucket_name}/timeseries",
            "DATA_STEWARD_REPORTS_URI": f"s3://{bucket_name}/{DATA_STEWARD_REPORTS_PREFIX}",
            # Bot run records (backend/bots/runs.py, #10477): the bots runner
            # reads them for its busy/cadence checks and writes this run's.
            "BOTS_STORAGE_URI": f"s3://{bucket_name}/{BOTS_PREFIX}",
            "BEDROCK_MODEL_ID": bedrock_model_id,
            # Same reason as the other scheduled Lambdas: the import chain reaches
            # backend.auth's module-level SECRET_KEY check.
            "JWT_SECRET": jwt_secret,
        }
        if mcp_server_url:
            steward_env["MCP_SERVER_URL"] = mcp_server_url
        if data_repo:
            steward_env["DATA_REPO"] = data_repo

        steward_fn = _lambda.DockerImageFunction(
            self,
            "DataStewardLambda",
            code=_lambda.DockerImageCode.from_image_asset(
                str(project_root),
                file="backend/Dockerfile.lambda",
                cmd=["backend.lambda_api.data_steward.lambda_handler"],
            ),
            environment=steward_env,
            log_group=self._lambda_log_group(self, "DataStewardLambdaLogGroup"),
            # Up to DATA_STEWARD_MAX_ISSUES investigations of several LLM and tool
            # calls each; the per-run limits bound cost, this bounds wall time.
            timeout=Duration.minutes(15),
            memory_size=512,
        )
        self._grant_bucket_access(
            steward_fn,
            bucket=data_bucket,
            allow_read=True,
            allow_put=True,
            allow_list=False,
            put_prefix=(DATA_STEWARD_REPORTS_PREFIX, BOTS_PREFIX),
        )
        self._grant_bedrock(steward_fn, bedrock_model_id)
        if mcp_server is not None:
            self._grant_mcp_invoke(mcp_server, steward_fn)
        elif mcp_function_arn:
            steward_fn.add_to_role_policy(
                iam.PolicyStatement(actions=["lambda:InvokeFunctionUrl"], resources=[mcp_function_arn])
            )
        events.Rule(
            self,
            "DailyDataStewardRun",
            schedule=events.Schedule.cron(minute="0", hour="2"),
            targets=[targets.LambdaFunction(steward_fn, retry_attempts=0)],
        )
        return steward_fn

    def _add_decision_journal_lambda(
        self,
        *,
        project_root,
        data_bucket: s3.Bucket,
        env: str,
        data_branch: str,
        data_repo: str | None,
        jwt_secret: str,
    ) -> _lambda.DockerImageFunction:
        """Daily decision-journal run (#10481, #10525) at 03:00 UTC.

        After the 00:00 price refresh, 01:00 trading agent and 02:00 data
        steward, so reviews price against the freshest cache. Must match
        ``DecisionJournalBot.default_schedule`` (backend/decision_journal/bot.py).

        Least privilege, audited along
        lambda_api/decision_journal.py:lambda_handler →
        bots/runner.py:handle_lambda_event → decision_journal/bot.py:
        DecisionJournalBot.run → run():

        - Run record and settings: bots/runs.py:_load/save_run and
          bots/settings.py:load_settings → BOTS_STORAGE_URI (bots/): GetObject
          and PutObject on bots/*. Their reads use S3JSONStorage.load, which
          treats a 403 on a missing key as empty, so no ListBucket there (as
          for the other bot Lambdas).
        - Owners: bot.py:known_owners → investment_plan.py:plan_owners and
          decision_journal/store.py:journal_owners → OwnerDocumentStore.owners
          → storage.py:list_s3_json_stems (list_objects_v2): ListBucket on
          plans/ and decision_journal/. The plans are never read or written:
          no GetObject or PutObject on plans/.
        - Journals: store.py:load_journal → S3JSONStorage.load_existing
          (GetObject; ListBucket makes a missing <owner>.json a NoSuchKey
          rather than a 403, which raises) and store.py:save_journal →
          put_object: GetObject and PutObject on decision_journal/*.
        - Transactions: bot.py:_all_transactions →
          routes/transactions.py:load_all_transactions(S3AccountsStore) →
          accounts_store.py:S3AccountsStore.iter_transaction_documents
          (list_objects_v2 + get_object under writable-accounts/): ListBucket
          and GetObject there, read-only. config.accounts_root is the empty
          local /tmp/data/accounts, so accounts/ in S3 is never read.
        - Prices: review.py:run_due_reviews → prices.py:load_return_series →
          timeseries/cache.py:load_meta_timeseries_range and
          total_return.py:total_return_frame → corporate_actions.py:
          stored_dividends (TIMESERIES_CACHE_BASE/corporate_actions):
          read-only timeseries cache grant. Instrument metadata comes from the
          image (METADATA_BUCKET is unset), so no instruments/ access.
        """

        bucket_name = data_bucket.bucket_name
        journal_env = {
            "APP_ENV": env,
            "DATA_BUCKET": bucket_name,
            "DATA_BRANCH": data_branch,
            "TIMESERIES_CACHE_BASE": f"s3://{bucket_name}/timeseries",
            # bot.py:_all_transactions builds S3AccountsStore, whose prefix is
            # read from this env var at import (backend/common/data_providers.py).
            "WRITABLE_ACCOUNTS_PREFIX": WRITABLE_ACCOUNTS_PREFIX,
            "PLANS_URI": f"s3://{bucket_name}/{PLANS_PREFIX}",
            "DECISION_JOURNAL_URI": f"s3://{bucket_name}/{DECISION_JOURNAL_PREFIX}",
            "BOTS_STORAGE_URI": f"s3://{bucket_name}/{BOTS_PREFIX}",
            # Same backend.auth import-time SECRET_KEY check as the other jobs.
            "JWT_SECRET": jwt_secret,
        }
        if data_repo:
            journal_env["DATA_REPO"] = data_repo

        journal_fn = _lambda.DockerImageFunction(
            self,
            "DecisionJournalLambda",
            code=_lambda.DockerImageCode.from_image_asset(
                str(project_root),
                file="backend/Dockerfile.lambda",
                cmd=["backend.lambda_api.decision_journal.lambda_handler"],
            ),
            environment=journal_env,
            log_group=self._lambda_log_group(self, "DecisionJournalLambdaLogGroup"),
            # Matches DecisionJournalBot.timeout_minutes (a stale "running"
            # record is treated as crashed after that long).
            timeout=Duration.minutes(15),
            memory_size=512,
        )
        journal_fn.add_to_role_policy(
            iam.PolicyStatement(
                actions=["s3:GetObject"],
                resources=[
                    data_bucket.arn_for_objects(f"{prefix}/*")
                    for prefix in (DECISION_JOURNAL_PREFIX, WRITABLE_ACCOUNTS_PREFIX, BOTS_PREFIX)
                ],
            )
        )
        self._grant_bucket_access(
            journal_fn,
            bucket=data_bucket,
            allow_read=False,
            allow_put=True,
            allow_list=True,
            list_prefix=(PLANS_PREFIX, DECISION_JOURNAL_PREFIX, WRITABLE_ACCOUNTS_PREFIX),
            put_prefix=(DECISION_JOURNAL_PREFIX, BOTS_PREFIX),
        )
        self._grant_timeseries_cache_access(journal_fn, bucket=data_bucket, allow_put=False)
        events.Rule(
            self,
            "DailyDecisionJournalRun",
            schedule=events.Schedule.cron(minute="0", hour="3"),
            targets=[targets.LambdaFunction(journal_fn, retry_attempts=0)],
        )
        return journal_fn

    def _add_retirement_readiness_lambda(
        self,
        *,
        project_root,
        data_bucket: s3.Bucket,
        env: str,
        data_branch: str,
        data_repo: str | None,
        jwt_secret: str,
        list_prefixes: Sequence[str],
    ) -> _lambda.DockerImageFunction:
        """Quarterly retirement readiness run (#10510) at 09:00 UTC on 1 Jan/Apr/Jul/Oct.

        Must match ``backend.retirement.bot.QUARTERLY``. Least privilege,
        audited along lambda_api/retirement_readiness.py:lambda_handler
        (system_job_context) → bots/runner.py:handle_lambda_event →
        retirement/bot.py:RetirementReadinessBot.run → readiness.py:run:

        - Run record and settings: bots/runs.py:save_run and
          bots/settings.py:load_settings under BOTS_STORAGE_URI: GetObject and
          PutObject on bots/*.
        - Owners: bot.py:_owners → common/investment_plan.py:plan_owners →
          owner_documents.py:OwnerDocumentStore.owners →
          storage.py:list_s3_json_stems: ListBucket on plans/.
        - Plan: readiness.py:_plan_weights → investment_plan.py:load_plan →
          S3JSONStorage.load_existing: GetObject on plans/ (read only; ListBucket
          makes a missing plan a NoSuchKey, reported as "no investment plan").
        - Reports: retirement/history.py:previous_run (S3JSONStorage.load) and
          readiness.py:_store → history.py:save_run: Get/PutObject on
          retirement_readiness/*, the only data prefix it writes.
        - Forecast and fees: routes/pension.py:forecast_for_owner →
          _load_dob (accounts/<owner>/person.json) and
          common/portfolio.py:build_owner_portfolio (owner discovery lists
          accounts/, the price snapshot under prices/), also reached from
          retirement/defaults.py:pension_fee: GetObject, ListBucket on
          accounts/, writable-accounts/ and prices/ (as for TradingAgentLambda).
        - Long-history returns and the gilt yield: long_history.py:
          _read_s3_text and timeseries/boe_rates.py:load_boe_series read the
          timeseries cache: read-only timeseries grant.
        - Contribution schedule: allowance_guardian/schedule.py:load_schedule
          reads the local data root only, so no S3 grant.
        - Narrative: retirement/agent.py:_default_llm needs MCP_SERVER_URL,
          which is not set, so the deterministic template is used: no Bedrock
          or MCP grant.

        Bucket-wide GetObject like the other portfolio-reading jobs
        (TrendWatchLambda, PensionReportLambda); no DeleteObject.
        """

        bucket_name = data_bucket.bucket_name
        readiness_env = {
            "APP_ENV": env,
            "DATA_BUCKET": bucket_name,
            "DATA_BRANCH": data_branch,
            "TIMESERIES_CACHE_BASE": f"s3://{bucket_name}/timeseries",
            "PLANS_URI": f"s3://{bucket_name}/{PLANS_PREFIX}",
            "RETIREMENT_READINESS_URI": f"s3://{bucket_name}/{RETIREMENT_READINESS_PREFIX}",
            "BOTS_STORAGE_URI": f"s3://{bucket_name}/{BOTS_PREFIX}",
            # Same backend.auth import-time SECRET_KEY check as the other jobs.
            "JWT_SECRET": jwt_secret,
        }
        if data_repo:
            readiness_env["DATA_REPO"] = data_repo

        readiness_fn = _lambda.DockerImageFunction(
            self,
            "RetirementReadinessLambda",
            code=_lambda.DockerImageCode.from_image_asset(
                str(project_root),
                file="backend/Dockerfile.lambda",
                cmd=["backend.lambda_api.retirement_readiness.lambda_handler"],
            ),
            environment=readiness_env,
            log_group=self._lambda_log_group(self, "RetirementReadinessLambdaLogGroup"),
            # Matches RetirementReadinessBot.timeout_minutes (a stale "running"
            # record is treated as crashed after that long).
            timeout=Duration.minutes(15),
            memory_size=1024,
        )
        self._grant_bucket_access(
            readiness_fn,
            bucket=data_bucket,
            allow_read=True,
            allow_put=True,
            allow_list=True,
            list_prefix=list_prefixes,
            put_prefix=(RETIREMENT_READINESS_PREFIX, BOTS_PREFIX),
        )
        self._grant_timeseries_cache_access(readiness_fn, bucket=data_bucket, allow_put=False)
        events.Rule(
            self,
            "QuarterlyRetirementReadinessRun",
            schedule=events.Schedule.cron(minute="0", hour="9", day="1", month="1,4,7,10"),
            targets=[targets.LambdaFunction(readiness_fn, retry_attempts=0)],
        )
        return readiness_fn

    def _add_allowance_guardian_lambda(
        self,
        *,
        project_root,
        data_bucket: s3.Bucket,
        env: str,
        data_branch: str,
        data_repo: str | None,
        jwt_secret: str,
    ) -> _lambda.DockerImageFunction:
        """Monthly allowance guardian run (#10495) at 04:00 UTC on the 1st.

        After the 00:00 price refresh. Must match
        ``backend.allowance_guardian.bot.MONTHLY``. Least privilege, audited
        along lambda_api/allowance_guardian.py:lambda_handler
        (system_job_context) → bots/runner.py:handle_lambda_event →
        allowance_guardian/bot.py:AllowanceGuardianBot.run →
        allowance_guardian/report.py:run:

        - Run record and settings: bots/runs.py:save_run and
          bots/settings.py:load_settings → BOTS_STORAGE_URI (bots/): GetObject
          and PutObject on bots/*, the only prefix it writes.
        - Owners: bot.py:_owners → common/data_loader.py:list_plots →
          _list_aws_plots → data_providers.py:S3DataProvider.list_plots
          (list_objects_v2 under accounts/ and writable-accounts/) and
          load_person_meta (get_object accounts/<owner>/person.json, else the
          writable copy): ListBucket on both prefixes, GetObject on
          accounts/*/person.json and writable-accounts/*.
        - Schedules: report.py:run → schedule.py:load_schedule →
          owner_documents.py:OwnerDocumentStore.read →
          S3JSONStorage.load_existing under CONTRIBUTION_SCHEDULES_URI:
          GetObject on contribution_schedules/* (read only; ListBucket makes
          a never-saved schedule a NoSuchKey, read as empty, not a 403).
        - Transactions: report.py:_owner_transactions →
          routes/transactions.py:load_all_transactions(S3AccountsStore) →
          accounts_store.py:S3AccountsStore.iter_transaction_documents and
          read_store_holdings (list_objects_v2 + get_object under
          writable-accounts/): ListBucket and GetObject there, read-only.
          config.accounts_root is the empty local /tmp/data/accounts.
        - Allowances: allotmint-pro's annual_allowance_info and
          carry_forward_view compute from the transactions passed in; no
          S3 access. Instrument metadata comes from the image (METADATA_BUCKET
          is unset).
        - No LLM: the bot calls report.run without ``explain``, so
          allowance_guardian/agent.py never runs: no Bedrock or MCP grant.

        No DeleteObject, no timeseries access.
        """

        bucket_name = data_bucket.bucket_name
        guardian_env = {
            "APP_ENV": env,
            "DATA_BUCKET": bucket_name,
            "DATA_BRANCH": data_branch,
            # backend/timeseries/cache.py raises at import without it. The
            # guardian never reads prices, so there is no timeseries grant.
            "TIMESERIES_CACHE_BASE": f"s3://{bucket_name}/timeseries",
            # report.py:_owner_transactions builds S3AccountsStore, whose prefix
            # is read from this env var at import (backend/common/data_providers.py).
            "WRITABLE_ACCOUNTS_PREFIX": WRITABLE_ACCOUNTS_PREFIX,
            "CONTRIBUTION_SCHEDULES_URI": f"s3://{bucket_name}/{CONTRIBUTION_SCHEDULES_PREFIX}",
            "BOTS_STORAGE_URI": f"s3://{bucket_name}/{BOTS_PREFIX}",
            # Same backend.auth import-time SECRET_KEY check as the other jobs.
            "JWT_SECRET": jwt_secret,
        }
        if data_repo:
            guardian_env["DATA_REPO"] = data_repo

        guardian_fn = _lambda.DockerImageFunction(
            self,
            "AllowanceGuardianLambda",
            code=_lambda.DockerImageCode.from_image_asset(
                str(project_root),
                file="backend/Dockerfile.lambda",
                cmd=["backend.lambda_api.allowance_guardian.lambda_handler"],
            ),
            environment=guardian_env,
            log_group=self._lambda_log_group(self, "AllowanceGuardianLambdaLogGroup"),
            # Matches AllowanceGuardianBot.timeout_minutes (a stale "running"
            # record is treated as crashed after that long).
            timeout=Duration.minutes(10),
            memory_size=512,
        )
        guardian_fn.add_to_role_policy(
            iam.PolicyStatement(
                actions=["s3:GetObject"],
                resources=[data_bucket.arn_for_objects("accounts/*/person.json")]
                + [
                    data_bucket.arn_for_objects(f"{prefix}/*")
                    for prefix in (
                        CONTRIBUTION_SCHEDULES_PREFIX,
                        WRITABLE_ACCOUNTS_PREFIX,
                        BOTS_PREFIX,
                    )
                ],
            )
        )
        self._grant_bucket_access(
            guardian_fn,
            bucket=data_bucket,
            allow_read=False,
            allow_put=True,
            allow_list=True,
            list_prefix=("accounts", CONTRIBUTION_SCHEDULES_PREFIX, WRITABLE_ACCOUNTS_PREFIX),
            put_prefix=(BOTS_PREFIX,),
        )
        events.Rule(
            self,
            "MonthlyAllowanceGuardianRun",
            schedule=events.Schedule.cron(minute="0", hour="4", day="1"),
            targets=[targets.LambdaFunction(guardian_fn, retry_attempts=0)],
        )
        return guardian_fn

    def _bedrock_model_id(self) -> str:
        return (
            self.node.try_get_context("bedrock_model_id")
            or os.getenv("BEDROCK_MODEL_ID")
            or DEFAULT_BEDROCK_MODEL_ID
        )

    def _grant_bedrock(self, fn: _lambda.IFunction, model_id: str) -> None:
        """Allow ``fn`` to invoke exactly ``model_id``, never "foundation-model/*".

        Through an inference profile, the foundation-model statement is
        conditioned on that profile, so the model can't be invoked directly.
        """
        profile_resources, model_resources = _bedrock_invoke_resources(
            region=self.region, account=self.account, model_id=model_id
        )
        actions = ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"]
        if profile_resources:
            fn.add_to_role_policy(iam.PolicyStatement(actions=actions, resources=profile_resources))
        fn.add_to_role_policy(
            iam.PolicyStatement(
                actions=actions,
                resources=model_resources,
                conditions=(
                    {"StringEquals": {"bedrock:InferenceProfileArn": profile_resources[0]}}
                    if profile_resources
                    else None
                ),
            )
        )

    @staticmethod
    def _grant_mcp_invoke(mcp_server: _lambda.IFunction, caller: _lambda.IFunction) -> None:
        """Let ``caller`` call the MCP server's AWS_IAM Function URL over SigV4."""

        # InvokeFunctionUrl is what the Function URL checks; InvokeFunction is
        # also required for URLs created after AWS's 2025 permission change.
        mcp_server.grant_invoke_url(caller)
        mcp_server.grant_invoke(caller)

    def _add_mcp_server(
        self,
        *,
        image_code: _lambda.DockerImageCode,
        data_bucket: s3.Bucket,
        env: str,
        data_branch: str,
        data_repo: str | None,
        jwt_secret: str,
        list_prefixes: Sequence[str],
    ) -> tuple[_lambda.DockerImageFunction, str]:
        """The allotmint-pro MCP server (#11052): read-only data tools for chat and the agents.

        Ported from allotmint-pro's stack, but built from the shared image (which
        already carries the pinned allotmint-pro wheel) with the MCP handler as
        its command. Returns the function and the URL its MCP clients use.
        """

        bucket_name = data_bucket.bucket_name
        mcp_env = {
            "APP_ENV": env,
            # The Function URL enforces AWS_IAM auth before the Lambda runs, so
            # it must not do its own JWT decode; without this backend.auth's
            # import-time SECRET_KEY check fails whenever APP_ENV is "aws".
            "DISABLE_AUTH": "true",
            "DATA_BUCKET": bucket_name,
            "DATA_BRANCH": data_branch,
            "APP_REGION": self.region,
            "TIMESERIES_CACHE_BASE": f"s3://{bucket_name}/timeseries",
            "METADATA_BUCKET": bucket_name,
            "METADATA_PREFIX": METADATA_PREFIX,
            # Every Lambda gets it: the import chain reaches backend.auth's
            # module-level SECRET_KEY check (see test_all_lambda_functions_have_jwt_secret_env_var).
            "JWT_SECRET": jwt_secret,
        }
        if data_repo:
            mcp_env["DATA_REPO"] = data_repo
        mcp_fn = _lambda.DockerImageFunction(
            self,
            "McpServerLambda",
            code=image_code,
            environment=mcp_env,
            log_group=self._lambda_log_group(self, "McpServerLambdaLogGroup"),
            timeout=Duration.seconds(30),
            memory_size=512,
        )
        # search_web / create_github_issue credentials: SSM parameter names plus
        # GetParameter on exactly those parameters; values never in the template.
        McpServerSecrets(self, "McpServerSecrets").attach(mcp_fn)
        # Read-only: no MCP tool writes to the bucket.
        self._grant_bucket_access(
            mcp_fn,
            bucket=data_bucket,
            allow_read=True,
            allow_put=False,
            allow_list=True,
            list_prefix=list_prefixes,
        )
        self._grant_timeseries_cache_access(mcp_fn, bucket=data_bucket, allow_put=False)
        # SigV4-signed endpoint for the server-side MCP clients only (the
        # frontend can't sign); callers are granted explicitly via _grant_mcp_invoke.
        function_url = mcp_fn.add_function_url(auth_type=_lambda.FunctionUrlAuthType.AWS_IAM)
        CfnOutput(self, "McpServerFunctionUrl", value=function_url.url)
        # FastMCP serves streamable HTTP at "/mcp", and the client uses the URL
        # verbatim. Rebuilt from the host so it is ".../mcp" with or without the
        # Function URL's trailing "/".
        host = Fn.select(2, Fn.split("/", function_url.url))
        return mcp_fn, Fn.join("", ["https://", host, "/mcp"])

    def __init__(self, scope: Construct, construct_id: str, **kwargs) -> None:
        super().__init__(scope, construct_id, **kwargs)

        project_root = resolve_app_root(self.node)

        data_repo = os.getenv("DATA_REPO")
        data_branch = os.getenv("DATA_BRANCH", "main")
        budget_limit_usd = float(
            self.node.try_get_context("monthly_budget_limit_usd")
            or os.getenv("MONTHLY_BUDGET_LIMIT_USD", "5")
        )
        noncurrent_expiry_days = int(
            self.node.try_get_context("data_bucket_noncurrent_expiry_days")
            or os.getenv("DATA_BUCKET_NONCURRENT_EXPIRY_DAYS", "30")
        )
        budget_alert_email = self.node.try_get_context("budget_alert_email") or os.getenv(
            "BUDGET_ALERT_EMAIL"
        )
        # Public account-signup request flow (#4352, #5367). These vars must be
        # set for the create-account form and admin approval email flow to work.
        # Supplied via CDK context or env var rather than hardcoded in the stack.
        signup_admin_email = self.node.try_get_context("signup_admin_email") or os.getenv(
            "SIGNUP_ADMIN_EMAIL", ""
        )
        signup_approval_base_url = self.node.try_get_context("signup_approval_base_url") or os.getenv(
            "SIGNUP_APPROVAL_BASE_URL", ""
        )
        signup_login_url = self.node.try_get_context("signup_login_url") or os.getenv(
            "SIGNUP_LOGIN_URL", ""
        )
        # Bootstrap allowlist for backend.auth._allowed_emails() (#6130): lets a
        # deployment's designated owner(s) authenticate before any account is
        # provisioned in S3. Optional -- when unset, config.lambda.yaml's
        # baked-in `auth.allowed_emails` default applies instead.
        allowed_emails = self.node.try_get_context("allowed_emails") or os.getenv("ALLOWED_EMAILS", "")
        # SES sender identity used as the `Source` for signup/pension-report
        # emails (backend/emails/*.py's `_SENDER_EMAIL`, from `WEEKLY_REPORT_FROM`,
        # defaulting to "no-reply@allotmint.com"). Used below to scope the
        # `ses:SendEmail` IAM grants to this identity instead of `"*"` (#5372).
        ses_sender_email = self.node.try_get_context("ses_sender_email") or os.getenv(
            "WEEKLY_REPORT_FROM", "no-reply@allotmint.com"
        )
        ses_send_email_resources = [
            f"arn:aws:ses:{self.region}:{self.account}:identity/{ses_sender_email}"
        ]
        # Cadence for the pension report Lambda's EventBridge rule (issue #2758).
        # "weekly" -> every Monday; "monthly" -> the 1st of the month. Configurable
        # via CDK context or env var rather than hardcoded in the rule itself.
        pension_report_cadence = (
            self.node.try_get_context("pension_report_cadence")
            or os.getenv("PENSION_REPORT_CADENCE")
            or "weekly"
        )
        if pension_report_cadence not in {"weekly", "monthly"}:
            raise ValueError(
                "pension_report_cadence must be 'weekly' or 'monthly', got "
                f"{pension_report_cadence!r}"
            )
        data_bucket = s3.Bucket(
            self,
            "PortfolioDataBucket",
            block_public_access=s3.BlockPublicAccess.BLOCK_ALL,
            encryption=s3.BucketEncryption.S3_MANAGED,
            enforce_ssl=True,
            versioned=True,
            lifecycle_rules=[
                s3.LifecycleRule(
                    noncurrent_version_expiration=Duration.days(noncurrent_expiry_days)
                ),
                s3.LifecycleRule(
                    id="ExpireChatHistory",
                    prefix=f"{CHAT_HISTORY_PREFIX}/",
                    expiration=Duration.days(CHAT_HISTORY_RETENTION_DAYS),
                    noncurrent_version_expiration=Duration.days(CHAT_HISTORY_NONCURRENT_DAYS),
                ),
            ],
        )

        bucket_name = data_bucket.bucket_name
        # Every function that discovers owners or loads accounts also lists
        # WRITABLE_ACCOUNTS_PREFIX: S3DataProvider overlays it on accounts/
        # (#11560), listing it in list_plots, and without ListBucket a missing
        # writable/<owner>/<account>.json is a 403 instead of the NoSuchKey that
        # falls back to accounts/. GetObject comes from each role's read grant.
        lambda_list_prefixes = {
            # alerts/, prices/, and instruments/ are included because S3 returns 403
            # (not 404) when a key is absent and the caller lacks s3:ListBucket on
            # that prefix, which prevents the fallback logic in alerts.py, the
            # price-snapshot loader, and instruments.py from distinguishing "missing"
            # from "denied". Without ListBucket on instruments/, every metadata lookup
            # for a ticker not already cached locally falls back to a live Yahoo
            # Finance call plus a failed local write (the Lambda filesystem is
            # read-only), which is slow enough per-ticker to time out the whole
            # request once repeated across a portfolio's instruments (issue #5015).
            # PriceRefreshLambda and TradingAgentLambda also import the price loader
            # during cold start.
            "backend": (
                "accounts",
                "alerts",
                "instruments",
                # nav/navs.csv (backend/common/nav.py::load_nav_csv_s3): without
                # ListBucket a not-yet-uploaded file is a 403, not a NoSuchKey,
                # so the provider would log a failure on every lookup instead of
                # quietly using the bundled copy. GetObject is already
                # covered by the bucket-wide read grant below.
                "nav",
                "prices",
                "queries",
                "timeseries/meta",
                "transactions",
                # Trend-watch reports, detector state and mute lists (#10476):
                # ListBucket lets backend/common/storage.py tell a not-yet-written
                # trend_watch/<owner>/latest.json (404) from denied access (403).
                "trend_watch",
                # Saved watchlists (#10713, backend/common/watchlists.py):
                # without ListBucket a user's not-yet-saved
                # watchlists/<hash>.json is a 403, which the store must treat
                # as unavailable rather than "nothing saved", so no one could
                # ever save their first copy.
                "watchlists",
                # Investment plans and decision journals (#11159). Owner
                # discovery lists them: investment_plan.py:plan_owners and
                # decision_journal/store.py:journal_owners →
                # OwnerDocumentStore.owners → storage.py:list_s3_json_stems
                # (list_objects_v2). ListBucket also makes a not-yet-saved
                # <owner>.json a NoSuchKey, which S3JSONStorage.load_existing
                # reads as "absent"; a 403 there raises instead, so without it
                # nobody could save a first plan or journal entry.
                PLANS_PREFIX,
                DECISION_JOURNAL_PREFIX,
                # Contribution schedules (#10495): load_schedule →
                # OwnerDocumentStore.read → S3JSONStorage.load_existing, which
                # reads a never-saved <owner>.json as empty only when it is a
                # NoSuchKey; without ListBucket it is a 403 and GET/PUT
                # /allowance-guardian/{owner}/schedule would fail.
                CONTRIBUTION_SCHEDULES_PREFIX,
                # Goals and goal history (#11292, #11299): goals.py write paths
                # read through S3JSONStorage.load_existing, which needs a
                # not-yet-created goals/goals.json to be a NoSuchKey rather
                # than the 403 S3 returns without ListBucket.
                GOALS_PREFIX,
                # Last-visit records (#11195): routes/last_visit.py:
                # record_visit/dismiss_visit → common/last_visit.py:
                # record_visit/dismiss_visit → _update →
                # conditional_store.py:S3Store.read (get_object) reads a
                # NoSuchKey as "first visit"; without ListBucket a user's
                # not-yet-written last_visit/<hash>.json is a 403, which the
                # store raises as unavailable, so no visit could ever be
                # recorded. Get/PutObject come from the bucket-wide grants below.
                LAST_VISIT_PREFIX,
                # Per-owner digest settings (#10502): routes/bots_digest.py:
                # update_digest_settings → bots/digest_settings.py:save_settings
                # → _load_for_update → S3JSONStorage.load_existing reads a
                # not-yet-written bots/digest_settings.json as NoSuchKey only
                # with ListBucket here; a 403 raises, so no owner could save
                # settings until one existed. Get/PutObject come from the
                # bucket-wide grants below.
                BOTS_PREFIX,
                # Stored retirement verdicts (#12079): routes/plan_verdict.py:
                # record_snapshot → common/plan_verdict.py:save_snapshot →
                # _read_document → S3JSONStorage.load_existing reads a
                # not-yet-written plan_verdicts/<owner>.json as NoSuchKey only
                # with ListBucket here; a 403 raises (so a failed read never
                # overwrites the history), and no first verdict could be saved.
                # Get/PutObject come from the bucket-wide grants below.
                PLAN_VERDICTS_PREFIX,
                # Writable, per-owner account documents (manual holdings and
                # transaction writes) live under a dedicated prefix that is
                # separate from the read-only ``accounts/`` demo dataset so
                # writes never mutate shared data (issue #4275). ListBucket on
                # this prefix is required by AccountsStore list/iter paths;
                # object-level Get/Put are already granted bucket-wide below.
                WRITABLE_ACCOUNTS_PREFIX,
                # Root/empty prefix: the Data Explorer's root tree view calls
                # GET /data-explorer/tree with no path, which
                # backend/routes/data_explorer.py::_list_directory_s3("")
                # turns into list_objects_v2(Prefix="", Delimiter="/"). None
                # of the prefixes above match an empty s3:prefix condition
                # value, so without this entry S3 returns AccessDenied and
                # the route surfaces it as an HTTP 502 (issue #6110). This
                # "" entry is handled specially by _grant_bucket_access,
                # which adds only the exact "" condition value (no "/*"
                # wildcard), so it grants root-level listing only — not
                # recursive or bucket-wide access (umbrella issue #6109;
                # root-listing follow-up #6110).
                "",
            ),
            # price_refresh needs accounts/ to call list_objects_v2 via
            # S3DataProvider.list_plots() → list_all_unique_tickers() → list_portfolios().
            # Without this ListBucket on accounts/, list_objects_v2 returns AccessDenied,
            # refresh_prices() finds no tickers, and the snapshot is never written.
            # alerts/ lets price_triggers.watched_tickers() tell a missing
            # alerts/price_triggers.json (404) from denied access (403), which
            # otherwise drops every watched ticker from the refresh (#8805).
            "price_refresh": ("accounts", WRITABLE_ACCOUNTS_PREFIX, "alerts", "prices"),
            # trading_agent's run() discovers owners and tickers via
            # list_all_unique_tickers()/list_portfolios() -> list_plots(), which
            # needs ListBucket on accounts/ for the same reason as price_refresh
            # above; without it the Lambda fails at init with AccessDenied
            # (issue #8914).
            "trading_agent": ("accounts", WRITABLE_ACCOUNTS_PREFIX, "prices"),
            # trend_watch discovers owners via list_plots() (accounts/, as for
            # trading_agent), reads instrument metadata for benchmarks
            # (instruments/, see the backend entry above for why ListBucket
            # matters there) and reads/writes its own documents under
            # trend_watch/ (backend/trend_watch/storage.py, #10476).
            "trend_watch": (
                "accounts",
                WRITABLE_ACCOUNTS_PREFIX,
                "instruments",
                "prices",
                "trend_watch",
            ),
            # dividend_refresh reads holdings/transactions via AccountsStore
            # (iter_transaction_documents() → ListBucket on writable-accounts/)
            # and writes new DIVIDEND transactions back to the same prefix.
            # See backend/common/dividends.py::refresh_dividends() (issue #2750).
            "dividend_refresh": (WRITABLE_ACCOUNTS_PREFIX,),
            # pension_report calls list_portfolios() -> list_plots(), which needs
            # ListBucket on accounts/ for the same reason as price_refresh above
            # (issue #2758).
            "pension_report": ("accounts", WRITABLE_ACCOUNTS_PREFIX),
            # MCP server tools read portfolios, instrument metadata, prices and
            # timeseries metadata; same prefixes as allotmint-pro's stack (#11052).
            "mcp_server": (
                "accounts",
                WRITABLE_ACCOUNTS_PREFIX,
                "instruments",
                "prices",
                "timeseries/meta",
            ),
            # plan_brief discovers owners the same way (#10475). plans/:
            # plan_brief/service.py:run_brief → investment_plan.py:load_plan →
            # S3JSONStorage.load_existing, which reads a missing <owner>.json as
            # NoSuchKey (→ PlanNotFoundError, skipped in
            # lambda_api/plan_brief.py:_brief_owner) only with ListBucket here;
            # a 403 would raise instead (#10525).
            # plan_verdicts/ (#12079): plan_brief/service.py reads the stored
            # verdicts via plan_verdict.py:load_snapshots, which reads a
            # missing <owner>.json as "none yet" only when it is a NoSuchKey
            # rather than a 403 (logged as unreadable).
            "plan_brief": ("accounts", WRITABLE_ACCOUNTS_PREFIX, PLANS_PREFIX, PLAN_VERDICTS_PREFIX),
            # bots_digest discovers owners the same way and reads run records,
            # digest settings and saved digests under bots/ (#10501).
            "bots_digest": ("accounts", WRITABLE_ACCOUNTS_PREFIX, BOTS_PREFIX),
            # retirement_readiness lists plans/ for its owners and reads
            # portfolios and the price snapshot like trading_agent (#10510; see
            # _add_retirement_readiness_lambda for the audited call chain).
            "retirement_readiness": (
                "accounts",
                WRITABLE_ACCOUNTS_PREFIX,
                "prices",
                PLANS_PREFIX,
            ),
        }

        image_code = _lambda.DockerImageCode.from_image_asset(
            str(project_root), file="backend/Dockerfile.lambda"
        )

        env = self.node.try_get_context("app_env") or os.getenv("APP_ENV") or "aws"
        # Per-deploy override (e.g. a preview environment's own frontend URL),
        # supplied via CDK context or env var. Inserted at position 0 below so
        # it takes priority when dict.fromkeys() dedupes the final list.
        frontend_origin = self.node.try_get_context("frontend_origin") or os.getenv(
            "FRONTEND_ORIGIN"
        )
        # Operator-supplied additional origins (comma-separated), for cases the
        # base list + frontend_origin don't cover — e.g. a temporary staging
        # domain. Supplied via CDK context or the CORS_ORIGINS env var.
        extra_cors_origins = self.node.try_get_context("cors_origins") or os.getenv("CORS_ORIGINS")

        cors_origins = [
            # Docker-published frontend port (deploy/docker-compose.yml maps
            # the container's dev server onto 3000). Always present so a local
            # container works against a deployed backend without extra config.
            "http://localhost:3000",
            # AllotMint's own Vite dev server port -- 2568 spells ALOT on a
            # phone keypad (#7811), replacing Vite's default 5173. Kept for the
            # same reason as above. Both localhost entries are dev-only convenience:
            # they're baked in at synth time and only ever reach a deployed
            # stack if a developer points their local frontend at it, so they
            # are not normalised or rejected for non-local environments here
            # (audit for #4113 — no change needed).
            "http://localhost:2568",
            # Production frontend. Remove only if app.allotmint.io stops being
            # the production domain.
            "https://app.allotmint.io",
        ]
        if frontend_origin:
            cors_origins.insert(0, frontend_origin)
        if extra_cors_origins:
            cors_origins.extend(
                [origin.strip() for origin in extra_cors_origins.split(",") if origin.strip()]
            )
        cors_origins = list(dict.fromkeys(cors_origins))

        # Deliberately always-required (not routed through stacks.prod_env's
        # assert_prod_env_vars), unlike GITHUB_DEPLOY_ROLE_ARN in
        # StaticSiteStack: these two are needed for the Lambda to function in
        # every environment, including local/dev synths, not just prod. See
        # #4731.
        jwt_secret = os.getenv("JWT_SECRET", "")
        if not jwt_secret:
            raise ValueError("JWT_SECRET must be set in the environment before deploying")
        google_client_id = os.getenv("GOOGLE_CLIENT_ID", "")
        if not google_client_id:
            raise ValueError("GOOGLE_CLIENT_ID must be set in the environment before deploying")

        backend_env = {
            "GOOGLE_AUTH_ENABLED": "true",
            # API Gateway's gateway authorizer (demo_or_cognito_authorizer,
            # below -- either a valid Cognito ID token or a valid demo-scoped
            # token, #7522) runs before Lambda is invoked, so the Lambda must
            # not attempt its own Cognito JWT decode (DISABLE_AUTH="true").
            # Auth is still enforced — API Gateway rejects unauthenticated
            # requests before they reach Lambda. Demo-scoped tokens are the
            # one exception: backend.auth._resolve_demo_request independently
            # re-decodes and re-validates those regardless of DISABLE_AUTH,
            # since they carry read-only/owner-scoping semantics the gateway
            # authorizer does not itself enforce (see docs/AUTH.md).
            "DISABLE_AUTH": "true",
            # Per-owner access (#11087): with DISABLE_AUTH set, the owner/
            # email/viewers checks in person.json only run when this is "true".
            # Off until every person.json's email/viewers has been audited --
            # see the rollout checklist in docs/AUTH.md, then flip to "true".
            "ENFORCE_OWNER_ACCESS": "false",
            "DATA_BUCKET": bucket_name,
            "DATA_BRANCH": data_branch,
            # Writable per-owner account documents are persisted under this S3
            # prefix, separate from the read-only accounts/ demo data (#4275).
            "WRITABLE_ACCOUNTS_PREFIX": WRITABLE_ACCOUNTS_PREFIX,
            # APP_REGION is used instead of AWS_REGION because AWS_REGION is a reserved
            # Lambda runtime variable and cannot be set as a custom environment variable.
            "APP_REGION": self.region,
            "CORS_ORIGINS": ",".join(cors_origins),
            "JWT_SECRET": jwt_secret,
            "GOOGLE_CLIENT_ID": google_client_id,
            # Release tag + short SHA from deploy-lambda.yml, reported by
            # GET /health and shown in the UI (#11029).
            "APP_VERSION": os.getenv("APP_VERSION") or "dev",
            "TIMESERIES_CACHE_BASE": f"s3://{bucket_name}/timeseries",
            # Without this, backend.common.instruments._s3_location() returns
            # None and auto-created instrument metadata falls back to writing
            # under /var/task, which is read-only in Lambda (issue #4930).
            # Shares the existing data bucket/grants rather than a dedicated
            # bucket, mirroring TIMESERIES_CACHE_BASE above.
            "METADATA_BUCKET": bucket_name,
            "METADATA_PREFIX": METADATA_PREFIX,
            "CHAT_HISTORY_STORAGE_URI": f"s3://{bucket_name}/{CHAT_HISTORY_PREFIX}",
            # GET/POST /plan-brief/* read and save briefs where the monthly
            # PlanBriefLambda writes them (#10475).
            "PLAN_BRIEFS_URI": f"s3://{bucket_name}/{PLAN_BRIEFS_PREFIX}",
            # GET/POST /plan-verdict/{owner}[/baseline] (#12079):
            # plan_verdict.py:load_snapshots/save_snapshot → S3JSONStorage
            # get_object/put_object, covered by the bucket-wide grants below.
            "PLAN_VERDICTS_URI": f"s3://{bucket_name}/{PLAN_VERDICTS_PREFIX}",
            "RETIREMENT_READINESS_URI": f"s3://{bucket_name}/{RETIREMENT_READINESS_PREFIX}",
            # Plans and decision journals (#11159): load_plan/save_plan and
            # load_journal/save_journal read and write <prefix>/<owner>.json
            # via S3JSONStorage get_object/put_object, covered by the
            # bucket-wide Get/PutObject grant below.
            "PLANS_URI": f"s3://{bucket_name}/{PLANS_PREFIX}",
            "DECISION_JOURNAL_URI": f"s3://{bucket_name}/{DECISION_JOURNAL_PREFIX}",
            # GET/PUT /allowance-guardian/{owner}/schedule (#10495):
            # schedule.py:load_schedule/save_schedule → OwnerDocumentStore,
            # covered by the bucket-wide Get/PutObject grant below; the
            # monthly AllowanceGuardianLambda reads the same documents.
            "CONTRIBUTION_SCHEDULES_URI": f"s3://{bucket_name}/{CONTRIBUTION_SCHEDULES_PREFIX}",
            "BOTS_STORAGE_URI": f"s3://{bucket_name}/{BOTS_PREFIX}",
            # Goals and goal history (#11292): read by backend/common/goals.py at
            # import; granted by _grant_goals_access below.
            "GOALS_STORAGE_URI": f"s3://{bucket_name}/{GOALS_KEY}",
            "GOAL_HISTORY_STORAGE_URI": f"s3://{bucket_name}/{GOAL_HISTORY_KEY}",
            # POST /last-visit/{slug}[/dismiss] (#11195): last_visit.py
            # _default_uri reads it, so the store's location and its
            # lambda_list_prefixes["backend"] entry share one constant.
            "LAST_VISIT_STORAGE_URI": f"s3://{bucket_name}/{LAST_VISIT_PREFIX}",
            # GET /bots shows the pension report's schedule (#10477).
            "PENSION_REPORT_CADENCE": pension_report_cadence,
        }
        if data_repo:
            backend_env["DATA_REPO"] = data_repo
        # Signup request env vars (#5367): conditional so empty/unset values
        # are not injected, which lets the route handler's 503 guard fire
        # cleanly instead of surfacing as a downstream SES error.
        if signup_admin_email:
            backend_env["SIGNUP_ADMIN_EMAIL"] = signup_admin_email
        if signup_approval_base_url:
            backend_env["SIGNUP_APPROVAL_BASE_URL"] = signup_approval_base_url
        if signup_login_url:
            backend_env["SIGNUP_LOGIN_URL"] = signup_login_url
        if allowed_emails:
            backend_env["ALLOWED_EMAILS"] = allowed_emails

        backend_log_group = self._lambda_log_group(self, "BackendLambdaLogGroup")
        backend_fn = _lambda.DockerImageFunction(
            self,
            "BackendLambda",
            code=image_code,
            environment=backend_env,
            log_group=backend_log_group,
            timeout=Duration.seconds(90),
            memory_size=1024,
        )
        backend_fn.add_environment("APP_ENV", env)
        # Read by backend/routes/logs.py::_read_cloudwatch_logs() so GET /logs
        # can surface recent backend output on AWS, where there is no writable
        # logs/backend.log to read (the Lambda filesystem is read-only and
        # stdout/stderr go to CloudWatch instead). See issue #6140.
        backend_fn.add_environment("BACKEND_LOG_GROUP_NAME", backend_log_group.log_group_name)

        moneyhub_token_store = MoneyhubTokenStore(self, "MoneyhubTokenStore")
        moneyhub_token_store.grant_read_write(backend_fn)
        backend_fn.add_environment(
            "MONEYHUB_TOKEN_PARAMETER_PREFIX",
            moneyhub_token_store.parameter_prefix,
        )

        # Support page "Pull from git" / "Push to git" (#11037): the backend
        # dispatches allotmint-data workflows, which assume data_sync.role.
        data_sync = DataSync(
            self,
            "DataSync",
            data_bucket=data_bucket,
            repo=self.node.try_get_context("data_sync_repo") or DEFAULT_DATA_SYNC_REPO,
        )
        data_sync.grant_read_token(backend_fn)
        backend_fn.add_environment("DATA_SYNC_REPO", data_sync.repo)
        backend_fn.add_environment("DATA_SYNC_TOKEN_PARAMETER", data_sync.token_parameter_name)

        # Chat, trend-watch and reconciliation explanations run a Bedrock
        # tool-calling loop against the MCP server (#11052).
        mcp_fn, mcp_server_url = self._add_mcp_server(
            image_code=_lambda.DockerImageCode.from_image_asset(
                str(project_root), file="backend/Dockerfile.lambda", cmd=[MCP_SERVER_HANDLER]
            ),
            data_bucket=data_bucket,
            env=env,
            data_branch=data_branch,
            data_repo=data_repo,
            jwt_secret=jwt_secret,
            list_prefixes=lambda_list_prefixes["mcp_server"],
        )
        self._grant_mcp_invoke(mcp_fn, backend_fn)
        backend_fn.add_environment("MCP_SERVER_URL", mcp_server_url)
        bedrock_model_id = self._bedrock_model_id()
        backend_fn.add_environment("BEDROCK_MODEL_ID", bedrock_model_id)
        self._grant_bedrock(backend_fn, bedrock_model_id)

        # BackendLambda: read + put + list for API data paths. Add an explicit
        # timeseries cache grant below so the synthesized IAM policy always covers
        # pyarrow's S3 parquet read/write/list behavior at timeseries/*.
        # Audited S3 list prefixes used by backend code paths:
        # - accounts/        (auth + portfolio enumeration)
        # - alerts/          (alert fallback path)
        # - nav/             (NAV store missing-vs-denied, backend/common/nav.py)
        # - prices/          (price snapshot loader)
        # - queries/         (saved query listing)
        # - timeseries/meta/ (timeseries admin listing)
        # - transactions/    (report transaction exports)
        # - plans/, decision_journal/ (owner listing, missing-vs-denied; #11159)
        # - last_visit/      (missing-vs-denied for last-visit records; #11195)
        # - bots/            (missing-vs-denied for digest settings; #10502)
        # - "" (root)        (Data Explorer root tree listing, issue #6110)
        self._grant_bucket_access(
            backend_fn,
            bucket=data_bucket,
            allow_read=True,
            allow_put=True,
            allow_list=True,
            list_prefix=lambda_list_prefixes["backend"],
        )
        self._grant_timeseries_cache_access(backend_fn, bucket=data_bucket, allow_put=True)
        self._grant_chat_history_access(backend_fn, bucket=data_bucket)
        self._grant_account_delete(backend_fn, bucket=data_bucket)
        # Explicit goals/* grant (#11292). It overlaps the bucket-wide grant above
        # today, but pins what the goals routes need if that grant is ever narrowed.
        self._grant_goals_access(backend_fn, bucket=data_bucket)

        # Lets GET /logs (backend/routes/logs.py::_read_cloudwatch_logs()) read
        # the Lambda's own recent output on AWS, where there is no writable
        # logs/backend.log to fall back to (issue #6140). Scoped to this
        # Lambda's own log group only, mirroring the read-only scoping already
        # granted to the CI deploy role below (issue #3742).
        backend_fn.add_to_role_policy(
            iam.PolicyStatement(
                actions=["logs:FilterLogEvents"],
                resources=[backend_log_group.log_group_arn],
            )
        )

        # SES send permission for signup admin/user notification emails (#5367).
        # The Lambda calls ses:SendEmail to notify the admin of new account
        # requests (signup_request.py) and to tell approved users their login
        # is ready (signup_approved.py). The pension report Lambda also sends
        # email via SES and receives the same grant further below.
        backend_fn.add_to_role_policy(
            iam.PolicyStatement(
                actions=["ses:SendEmail"],
                resources=ses_send_email_resources,
            )
        )

        # Read-only Cost Explorer access for GET /admin/aws-costs
        # (backend/routes/aws_costs_admin.py, issue #8016). Cost Explorer has
        # no resource-level ARNs, so this is necessarily a Resource="*"
        # statement, but it is scoped to the single read-only ce:GetCostAndUsage
        # action the route actually calls -- never ce:* or a write action.
        backend_fn.add_to_role_policy(
            iam.PolicyStatement(
                actions=["ce:GetCostAndUsage"],
                resources=["*"],
            )
        )

        ui_auth_client_id_default = self.node.try_get_context(
            "ui_auth_user_pool_client_id"
        ) or os.getenv("UI_AUTH_USER_POOL_CLIENT_ID")
        ui_auth_client_id_param_kwargs = {
            "type": "String",
            "allowed_pattern": ".+",
            "description": (
                "Cognito app client ID exported by StaticSiteStack for API JWT authorization."
            ),
        }
        if ui_auth_client_id_default:
            ui_auth_client_id_param_kwargs["default"] = ui_auth_client_id_default
        ui_auth_client_id_param = CfnParameter(
            self,
            "UiAuthUserPoolClientId",
            **ui_auth_client_id_param_kwargs,
        )

        ui_auth_domain_default = self.node.try_get_context("ui_auth_domain") or os.getenv(
            "UI_AUTH_DOMAIN"
        )
        ui_auth_domain_param = CfnParameter(
            self,
            "UiAuthDomain",
            type="String",
            allowed_pattern=".*",
            default=ui_auth_domain_default or "",
            description=(
                "Cognito hosted UI domain exported by StaticSiteStack, used by the frontend "
                "Cognito login flow (awsUiAuth.domain in /config response). "
                "Optional: leave empty to disable awsUiAuth in the backend /config response."
            ),
        )
        # Surfaced in the /config response as awsUiAuth so the frontend can
        # initiate the Cognito PKCE login flow (issue #4577). Added via
        # add_environment so the CfnParameter tokens resolve after definition.
        backend_fn.add_environment("UI_AUTH_DOMAIN", ui_auth_domain_param.value_as_string)
        backend_fn.add_environment("UI_AUTH_CLIENT_ID", ui_auth_client_id_param.value_as_string)

        # SmokeTestClient (static_site_stack.py) is a separate Cognito app client
        # used only by the deploy workflow's post-deploy smoke tests. Its tokens
        # must also pass the gateway authorizer's audience check (#7522's
        # GatewayAuthorizer below, formerly backend_authorizer's JWT audience),
        # otherwise every Cognito-protected route (e.g. /groups) returns 401
        # for the smoke test token even though /config and /health succeed
        # (#4027). Optional with an empty default so synths without a
        # configured smoke-test client still work.
        smoke_test_client_id_default = self.node.try_get_context(
            "smoke_test_user_pool_client_id"
        ) or os.getenv("SMOKE_TEST_USER_POOL_CLIENT_ID")
        smoke_test_client_id_param = CfnParameter(
            self,
            "SmokeTestUserPoolClientId",
            type="String",
            allowed_pattern=".*",
            default=smoke_test_client_id_default or "",
            description=(
                "Cognito app client ID for the deploy workflow's SmokeTestClient, "
                "exported by StaticSiteStack. Optional: leave empty if smoke tests "
                "run unauthenticated."
            ),
        )
        # Lambda authorizer for the ANY / and ANY /{proxy+} routes (#7522):
        # accepts EITHER a valid Cognito ID token (matching the UI/smoke-test
        # app client audience) OR a valid demo-scoped token minted by
        # backend.auth.create_demo_access_token, replacing the Cognito
        # HttpUserPoolAuthorizer this stack used to register for those two
        # routes. A demo token is signed with this app's own JWT_SECRET
        # (HS256), never issued by Cognito, so the native Cognito JWT
        # authorizer rejected it at the gateway before the Lambda ever ran --
        # see docs/AUTH.md ("Demo link (scoped read-only token)" -> "Known
        # deployment caveat") for the gap this closes.
        #
        # Reuses BackendLambda's own Docker image (this authorizer calls
        # backend.auth.decode_demo_token/is_cognito_id_token directly) with a
        # distinct entry point, mirroring PriceRefreshLambda/TradingAgentLambda/
        # DividendRefreshLambda/PensionReportLambda below, rather than
        # re-implementing JWT verification in a second codebase.
        #
        # results_cache_ttl=Duration.seconds(0) disables API Gateway's
        # authorizer-result caching. With a nonzero TTL, a Cognito ID token
        # presented just before its `exp` could still be admitted by a cached
        # "authorized" decision for up to the TTL window afterward, because
        # (per docs/AUTH.md) BackendLambda itself does not independently
        # re-check a Cognito token's signature/expiry when DISABLE_AUTH=true —
        # it trusts the gateway authorizer to have already done so. Disabling
        # the cache keeps that trust valid: every request re-invokes this
        # Lambda, so a token's exp is re-checked on every call, matching the
        # no-caching behaviour of the HttpUserPoolAuthorizer it replaces. The
        # cost is one extra Lambda invocation of latency per API request — the
        # trade-off issue #7522 itself calls out for keeping API Gateway (not
        # just the app layer) as the auth boundary for these routes.
        authorizer_code = _lambda.DockerImageCode.from_image_asset(
            str(project_root),
            file="backend/Dockerfile.lambda",
            cmd=["backend.lambda_api.demo_authorizer.lambda_handler"],
        )
        authorizer_env = {
            "APP_ENV": env,
            "DATA_BUCKET": bucket_name,
            "DATA_BRANCH": data_branch,
            "TIMESERIES_CACHE_BASE": f"s3://{bucket_name}/timeseries",
            "JWT_SECRET": jwt_secret,
            "UI_AUTH_USER_POOL_CLIENT_ID": ui_auth_client_id_param.value_as_string,
            "SMOKE_TEST_USER_POOL_CLIENT_ID": smoke_test_client_id_param.value_as_string,
        }
        if data_repo:
            authorizer_env["DATA_REPO"] = data_repo

        authorizer_log_group = self._lambda_log_group(self, "GatewayAuthorizerLambdaLogGroup")
        authorizer_fn = _lambda.DockerImageFunction(
            self,
            "GatewayAuthorizerLambda",
            code=authorizer_code,
            environment=authorizer_env,
            log_group=authorizer_log_group,
            # 29s, not e.g. 10s: this is a Docker-image cold start (pulling
            # the image, importing the shared backend package) invoked
            # synchronously in front of every single API request, so it needs
            # real headroom -- just under HTTP APIs' 30s integration timeout
            # ceiling, which also bounds how long API Gateway will wait on a
            # Lambda authorizer.
            timeout=Duration.seconds(29),
            memory_size=512,
        )
        # Deliberately no S3 grants here: unlike BackendLambda's own
        # trusted-gateway path (which independently re-checks the
        # allowed-emails allowlist against S3 -- see docs/AUTH.md), this
        # authorizer only checks structural token validity (signature/issuer/
        # expiry/audience for Cognito, signature/scope/owner-claim-shape/
        # expiry for demo) so it does not duplicate that S3-backed lookup on
        # every single API request. See backend.auth.is_cognito_id_token's
        # docstring.
        demo_or_cognito_authorizer = apigwv2_authorizers.HttpLambdaAuthorizer(
            "GatewayAuthorizer",
            authorizer_fn,
            response_types=[apigwv2_authorizers.HttpLambdaResponseType.SIMPLE],
            identity_source=["$request.header.Authorization"],
            results_cache_ttl=Duration.seconds(0),
        )
        backend_api = apigwv2.HttpApi(
            self,
            "BackendApi",
            cors_preflight=apigwv2.CorsPreflightOptions(
                allow_headers=["Authorization", "Content-Type", "X-CSRFToken"],
                allow_methods=[apigwv2.CorsHttpMethod.ANY],
                allow_origins=cors_origins,
                allow_credentials=True,
            ),
        )
        self.backend_api_url = backend_api.api_endpoint

        # Access logging on the default ($default) stage. The Cognito JWT
        # authorizer rejects unauthorized requests (e.g. the /owners 401 in
        # #4256) BEFORE they reach the Lambda, so those rejections are invisible
        # in the Lambda's own logs. Logging $context.authorizer.error alongside
        # the status/route makes gateway-level 401s observable in CloudWatch.
        # The format deliberately logs claims/status only — never the raw bearer
        # token — so no credentials land in the logs.
        access_log_group = logs.LogGroup(
            self,
            "BackendApiAccessLogGroup",
            retention=logs.RetentionDays.ONE_WEEK,
            removal_policy=RemovalPolicy.DESTROY,
        )
        default_stage = backend_api.default_stage
        assert default_stage is not None, "BackendApi must expose a default stage"
        cfn_default_stage = default_stage.node.default_child
        assert isinstance(
            cfn_default_stage, apigwv2.CfnStage
        ), "Expected the default stage's default child to be a CfnStage"
        cfn_default_stage.add_property_override(
            "AccessLogSettings.DestinationArn", access_log_group.log_group_arn
        )
        cfn_default_stage.add_property_override("AccessLogSettings.Format", ACCESS_LOG_FORMAT)

        backend_integration = apigwv2_integrations.HttpLambdaIntegration(
            "BackendLambdaIntegration", backend_fn
        )
        backend_api.add_routes(
            path="/health",
            methods=[apigwv2.HttpMethod.GET],
            integration=backend_integration,
            authorizer=apigwv2.HttpNoneAuthorizer(),
        )
        # GET /config is the frontend's pre-auth bootstrap endpoint (see
        # frontend/src/main.tsx Root.fetchConfig / getConfig()): it must be
        # reachable before the caller has a Cognito token so the app can
        # determine whether auth is required at all. PUT /config (admin
        # config mutation) stays JWT-protected via the /{proxy+} catch-all.
        backend_api.add_routes(
            path="/config",
            methods=[apigwv2.HttpMethod.GET],
            integration=backend_integration,
            authorizer=apigwv2.HttpNoneAuthorizer(),
        )
        # POST /token/google exchanges a Google ID token (from the frontend's
        # standalone Google Identity Services sign-in, frontend/src/LoginPage.tsx)
        # for an app JWT. The caller authenticates with Google, not Cognito, and
        # frontend/src/LoginPage.tsx sends this request with no Authorization
        # header at all — the gateway authorizer on the ANY /{proxy+} catch-all
        # would reject it with 401 before backend.auth.verify_google_token ever
        # runs, the same class of bug fixed for GET /config in #3873.
        #
        # POST /token/cognito is NOT listed here: it stays behind the gateway
        # authorizer via the /{proxy+} catch-all. The deployed frontend no longer
        # calls it — frontend/src/main.tsx applyCognitoIdToken now sends the
        # Cognito ID token directly as the Bearer header on every protected route,
        # which demo_or_cognito_authorizer (below) validates via
        # backend.auth.is_cognito_id_token against the same client audience —
        # see issue #4256 and #7522. Leaving /token/cognito authorizer-protected
        # is correct: it requires the same valid Cognito token, and the route's
        # pool/client match by construction.
        # ui_auth_client_id_param (above) is documented as a value exported by
        # StaticSiteStack's UiAuthClient (see cdk/stacks/static_site_stack.py
        # CfnOutput UiAuthUserPoolClientId). That same
        # UiAuthClient.user_pool_client_id is embedded in config.json's
        # awsUiAuth.clientId (static_site_stack.py, DeployRuntimeConfig), which
        # is what the frontend uses to sign in via Cognito and is also the ID
        # token's `aud`. So demo_or_cognito_authorizer and the frontend's
        # Cognito sign-in resolve to the same UiAuthClient — there is only one
        # Cognito user pool in this stack pairing, not two.
        backend_api.add_routes(
            path="/token/google",
            methods=[apigwv2.HttpMethod.POST],
            integration=backend_integration,
            authorizer=apigwv2.HttpNoneAuthorizer(),
        )
        # POST /token is the Google-login exchange endpoint documented in
        # docs/AUTH.md ("The frontend POSTs { id_token } to POST /token") and
        # called directly by mobile/App.tsx. Like POST /token/google above, the
        # caller has no Cognito/app token yet — they are presenting a Google ID
        # token (or, in local/dev-only branches, a username) to obtain a backend
        # JWT. Without an explicit route here it falls through to the
        # /{proxy+} ANY catch-all and the gateway authorizer rejects it with 401
        # before backend/app.py's login() ever runs — the same class of bug
        # already fixed for GET /config, POST /token/google, and POST
        # /signup/* (audit follow-up from #4798, issue #4800).
        backend_api.add_routes(
            path="/token",
            methods=[apigwv2.HttpMethod.POST],
            integration=backend_integration,
            authorizer=apigwv2.HttpNoneAuthorizer(),
        )
        # POST /signup/request, and the /signup/approve and /signup/reject
        # GET+POST pairs, are the public account-request/admin-approval flow
        # (see the module docstring in backend/routes/signup.py). None of these
        # callers hold a Cognito token: the visitor requesting an account has no
        # session yet, and the admin authorises via an unguessable single-use
        # token embedded in the emailed link, not a Bearer header. Without an
        # explicit route here they fall through to the /{proxy+} ANY catch-all
        # below and get rejected with 401 before backend/routes/signup.py ever
        # runs — the same class of bug already fixed for GET /config in #3873
        # and POST /token/google above (#4785).
        for signup_path in ("/signup/request", "/signup/approve", "/signup/reject"):
            methods = (
                [apigwv2.HttpMethod.POST]
                if signup_path == "/signup/request"
                else [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST]
            )
            backend_api.add_routes(
                path=signup_path,
                methods=methods,
                integration=backend_integration,
                authorizer=apigwv2.HttpNoneAuthorizer(),
            )
        # These explicit OPTIONS routes are NOT redundant with the HttpApi's
        # native `cors_preflight` config above (investigated for #4826).
        # AWS's own docs (Configure CORS for HTTP APIs -> "Configuring CORS
        # for an HTTP API with a $default route and an authorizer") say the
        # automatic preflight response only answers OPTIONS requests that
        # don't otherwise match a route. HTTP API route selection picks the
        # most specific match first: an exact "route + method" match beats a
        # "route + method with greedy {proxy+}" match, which beats $default
        # (see "Routing API requests" in the same guide). `ANY /` and
        # `ANY /{proxy+}` below are registered as explicit routes, and ANY
        # "matches all methods that you haven't defined for a route" - so
        # without an explicit OPTIONS route, an incoming OPTIONS request
        # would be caught by those ANY routes (not by the automatic CORS
        # response) and sent to the gateway authorizer. Browsers send preflight
        # OPTIONS without an Authorization header, so the authorizer
        # would reject it with 401 before CORS headers are ever returned -
        # reproducing #3945. Registering OPTIONS explicitly, with
        # HttpNoneAuthorizer(), is what gives it priority (exact method
        # match) over the ANY routes and keeps it off the gateway authorizer.
        backend_api.add_routes(
            path="/",
            methods=[apigwv2.HttpMethod.OPTIONS],
            integration=backend_integration,
            authorizer=apigwv2.HttpNoneAuthorizer(),
        )
        backend_api.add_routes(
            path="/{proxy+}",
            methods=[apigwv2.HttpMethod.OPTIONS],
            integration=backend_integration,
            authorizer=apigwv2.HttpNoneAuthorizer(),
        )
        backend_api.add_routes(
            path="/",
            methods=[apigwv2.HttpMethod.ANY],
            integration=backend_integration,
            authorizer=demo_or_cognito_authorizer,
        )
        backend_api.add_routes(
            path="/{proxy+}",
            methods=[apigwv2.HttpMethod.ANY],
            integration=backend_integration,
            authorizer=demo_or_cognito_authorizer,
        )

        # Scheduled function to refresh prices daily
        refresh_code = _lambda.DockerImageCode.from_image_asset(
            str(project_root),
            file="backend/Dockerfile.lambda",
            cmd=["backend.lambda_api.price_refresh.lambda_handler"],
        )
        refresh_env = {
            "APP_ENV": env,
            "DATA_BUCKET": bucket_name,
            "DATA_BRANCH": data_branch,
            "TIMESERIES_CACHE_BASE": f"s3://{bucket_name}/timeseries",
            # backend.lambda_api.price_refresh imports backend.common.portfolio_utils
            # -> ... -> backend.common.authz -> backend.auth, whose module-level
            # SECRET_KEY check raises RuntimeError when JWT_SECRET is unset and
            # APP_ENV is "aws" (backend/auth.py:39-51). Without this, the price-warm
            # invocation the deploy workflow runs after every deploy crashes at
            # Lambda cold start (issue: PriceRefreshLambda missing JWT_SECRET).
            "JWT_SECRET": jwt_secret,
        }
        # Run records for the Bots page (#10477, backend/bots/runner.py).
        refresh_env["BOTS_STORAGE_URI"] = f"s3://{bucket_name}/{BOTS_PREFIX}"
        if data_repo:
            refresh_env["DATA_REPO"] = data_repo

        refresh_log_group = self._lambda_log_group(self, "PriceRefreshLambdaLogGroup")
        refresh_fn = _lambda.DockerImageFunction(
            self,
            "PriceRefreshLambda",
            code=refresh_code,
            environment=refresh_env,
            log_group=refresh_log_group,
            timeout=Duration.minutes(10),
            memory_size=512,
        )

        # PriceRefreshLambda: read + put by known data keys, plus scoped ListBucket
        # on prices/ so the price-snapshot loader can distinguish missing snapshots
        # from denied access during cold start. The explicit timeseries cache grant
        # also allows ListBucket on timeseries/ because some S3 parquet clients list
        # the prefix before reading or writing cached parquet files.
        # See backend/timeseries/cache.py:_rolling_cache() and _save_parquet().
        self._grant_bucket_access(
            refresh_fn,
            bucket=data_bucket,
            allow_read=True,
            allow_put=True,
            allow_list=True,
            list_prefix=lambda_list_prefixes["price_refresh"],
        )
        self._grant_timeseries_cache_access(refresh_fn, bucket=data_bucket, allow_put=True)

        # Route all managed invocations through an explicit alias so Lambda
        # invoke permissions are qualified and remain compatible with AWS
        # authorization changes around Qualifier-based invocation.
        refresh_alias = _lambda.Alias(
            self,
            "PriceRefreshLambdaLiveAlias",
            alias_name="live",
            version=refresh_fn.current_version,
        )

        # Grant the CI deploy role permission to invoke the live alias so the
        # "Warm price snapshot" workflow step can call it after each deploy.
        # Dual-managed with bootstrap-deploy-role.sh (which bootstraps the role
        # before the first CDK deploy). This CDK grant re-applies on every
        # BackendLambdaStack deploy, keeping the permission current. See #3368.
        github_deploy_role_arn = os.getenv("GITHUB_DEPLOY_ROLE_ARN", "")
        if github_deploy_role_arn:
            # mutable=True is required: the role is bootstrapped externally
            # (bootstrap-deploy-role.sh) but CDK is the source of truth for
            # the inline policies attached below via add_to_principal_policy.
            # With mutable=False those calls would be no-ops and the grants
            # in this block would silently fail to apply. See #3370.
            github_role = iam.Role.from_role_arn(
                self, "GithubDeployRoleForLambdaInvoke", github_deploy_role_arn, mutable=True
            )
            refresh_alias.grant_invoke(github_role)

            # Grant the CI deploy role read access to the warmed price snapshot
            # so the "Warm price snapshot" workflow step's head-object check
            # succeeds. Mirrors the ReadPriceSnapshot/ListPricesPrefix
            # statements in bootstrap-deploy-role.sh (used only to bootstrap
            # the role before the first CDK deploy); this CDK grant is the
            # source of truth thereafter and re-applies on every
            # BackendLambdaStack deploy, preventing drift. See #3191, #3639.
            github_role.add_to_principal_policy(
                iam.PolicyStatement(
                    sid="ReadPriceSnapshot",
                    actions=["s3:GetObject"],
                    resources=[data_bucket.arn_for_objects("prices/latest_prices.json")],
                )
            )
            github_role.add_to_principal_policy(
                iam.PolicyStatement(
                    sid="ListPricesPrefix",
                    actions=["s3:ListBucket"],
                    resources=[data_bucket.bucket_arn],
                    conditions={"StringLike": {"s3:prefix": ["prices", "prices/*"]}},
                )
            )

            # Grant the CI deploy role read access to BackendLambda's CloudWatch
            # logs so the "Fetch BackendLambda CloudWatch logs" deploy steps can
            # surface post-deploy errors instead of silently swallowing
            # AccessDeniedException. Mirrors the FilterLogEvents statement in
            # bootstrap-deploy-role.sh; this CDK grant is the source of truth
            # thereafter and re-applies on every BackendLambdaStack deploy,
            # preventing drift. See #3742.
            # logs:DescribeLogStreams is also granted, following the
            # ReadPriceSnapshot/ListPricesPrefix pattern from #3191, so log
            # inspection tooling can enumerate the BackendLambda log streams
            # without an AccessDeniedException. See #3768.
            github_role.add_to_principal_policy(
                iam.PolicyStatement(
                    sid="FilterBackendLambdaLogEvents",
                    actions=["logs:FilterLogEvents", "logs:DescribeLogStreams"],
                    resources=[backend_log_group.log_group_arn],
                )
            )

        events.Rule(
            self,
            "DailyPriceRefresh",
            schedule=events.Schedule.cron(minute="0", hour="0"),
            targets=[targets.LambdaFunction(refresh_alias)],
        )

        # Invoke PriceRefreshLambda synchronously after each deployment so
        # prices/latest_prices.json is seeded in S3 before the smoke tests run.
        # REQUEST_RESPONSE blocks the CDK deploy until the Lambda finishes,
        # guaranteeing the snapshot is present by the time the smoke-test job
        # starts. The Trigger timeout (15 min) must be strictly greater than
        # refresh_fn.timeout (10 min) so the custom resource provider can wait
        # for the Lambda response before CloudFormation signals completion.
        #
        # NOTE: the Lambda handler catches all exceptions and writes an empty stub
        # snapshot on failure rather than raising, so a transient API outage does
        # not roll back the entire CloudFormation stack (which would happen if the
        # Lambda returned an error to the REQUEST_RESPONSE Trigger). The stub is
        # overwritten by the next successful scheduled EventBridge invocation.
        triggers.Trigger(
            self,
            "PriceRefreshOnDeploy",
            handler=refresh_fn,
            invocation_type=triggers.InvocationType.REQUEST_RESPONSE,
            timeout=Duration.minutes(15),
        )

        # Scheduled function to execute the trading agent
        agent_code = _lambda.DockerImageCode.from_image_asset(
            str(project_root),
            file="backend/Dockerfile.lambda",
            cmd=["backend.lambda_api.trading_agent.lambda_handler"],
        )
        agent_env = {
            "APP_ENV": env,
            "DATA_BUCKET": bucket_name,
            "DATA_BRANCH": data_branch,
            "TIMESERIES_CACHE_BASE": f"s3://{bucket_name}/timeseries",
            # See the matching comment on refresh_env above: this function's
            # import chain reaches backend.auth's module-level SECRET_KEY check
            # via backend.common.authz too.
            "JWT_SECRET": jwt_secret,
        }
        # Run records for the Bots page (#10477, backend/bots/runner.py).
        agent_env["BOTS_STORAGE_URI"] = f"s3://{bucket_name}/{BOTS_PREFIX}"
        if data_repo:
            agent_env["DATA_REPO"] = data_repo

        agent_log_group = self._lambda_log_group(self, "TradingAgentLambdaLogGroup")
        agent_fn = _lambda.DockerImageFunction(
            self,
            "TradingAgentLambda",
            code=agent_code,
            environment=agent_env,
            log_group=agent_log_group,
            # The 3 s / 128 MB defaults time out at init with memory exhausted
            # (issue #8914); match the other scheduled job Lambdas.
            timeout=Duration.minutes(5),
            memory_size=512,
        )

        # TradingAgentLambda: read-only data, no general put or list. It has scoped
        # ListBucket on prices/ so the price-snapshot loader can distinguish missing
        # snapshots from denied access during cold start, and on accounts/ for
        # owner/ticker discovery: trading_agent.py:run() and _alert_on_drawdown()
        # → list_all_unique_tickers()/list_portfolios() → S3DataProvider.list_plots()
        # (list_objects_v2 on accounts/); importing backend.common.instrument_api
        # also calls list_all_unique_tickers() at module load (issue #8914).
        # Audited: trading_agent.py:run() → load_prices_for_tickers()
        # → load_meta_timeseries_range() reads parquet from S3 by known key.
        # The trade log is not in S3: _log_trade() writes to TRADE_LOG_PATH (local
        # filesystem / CloudWatch). Its only S3 writes are its bots/ run record and
        # the alerts history object (both granted below). The timeseries cache
        # grant adds scoped GetObject and ListBucket so pyarrow can read cached
        # parquet files under timeseries/. allow_put=False enforces the read-only
        # invariant on the timeseries prefix.
        self._grant_bucket_access(
            agent_fn,
            bucket=data_bucket,
            allow_read=True,
            allow_put=False,
            allow_list=True,
            list_prefix=lambda_list_prefixes["trading_agent"],
        )
        self._grant_timeseries_cache_access(agent_fn, bucket=data_bucket, allow_put=False)
        # Its own run record under bots/ (backend/bots/runs.py::save_run, #10477).
        # Data stays read-only.
        agent_fn.add_to_role_policy(
            iam.PolicyStatement(
                actions=["s3:PutObject"],
                resources=[data_bucket.arn_for_objects(f"{BOTS_PREFIX}/*")],
            )
        )
        # Alerts history (#10831): bots/adapters.py:TradingAgentBot.run →
        # agent/trading_agent.py:run / _alert_on_drawdown → send_trade_alert →
        # common/alerts.py:publish_alert (also via alerts.py:send_push_notification).
        self._grant_alerts_history_write(agent_fn, bucket=data_bucket)

        events.Rule(
            self,
            "DailyTradingAgentRun",
            schedule=events.Schedule.cron(minute="0", hour="1"),
            targets=[targets.LambdaFunction(agent_fn)],
        )

        # Weekly holding trend watch (#10476): detector, data check, backtest and
        # report per owner, alerting through the trading-agent transports.
        trend_watch_code = _lambda.DockerImageCode.from_image_asset(
            str(project_root),
            file="backend/Dockerfile.lambda",
            cmd=["backend.lambda_api.trend_watch.lambda_handler"],
        )
        trend_watch_env = {
            "APP_ENV": env,
            "DATA_BUCKET": bucket_name,
            "DATA_BRANCH": data_branch,
            "TIMESERIES_CACHE_BASE": f"s3://{bucket_name}/timeseries",
            "TREND_WATCH_URI": f"s3://{bucket_name}/trend_watch",
            # See the matching comment on refresh_env above.
            "JWT_SECRET": jwt_secret,
        }
        # Run records for the Bots page (#10477, backend/bots/runner.py).
        trend_watch_env["BOTS_STORAGE_URI"] = f"s3://{bucket_name}/{BOTS_PREFIX}"
        if data_repo:
            trend_watch_env["DATA_REPO"] = data_repo

        trend_watch_log_group = self._lambda_log_group(self, "TrendWatchLambdaLogGroup")
        trend_watch_fn = _lambda.DockerImageFunction(
            self,
            "TrendWatchLambda",
            code=trend_watch_code,
            environment=trend_watch_env,
            log_group=trend_watch_log_group,
            # Five years of closes per holding plus a backtest per owner; the
            # LLM investigation, when an MCP server is configured, adds up to
            # max_investigated turns per owner.
            timeout=Duration.minutes(15),
            memory_size=1024,
        )

        # TrendWatchLambda: reads accounts, metadata, prices and the timeseries
        # cache like TradingAgentLambda (service.py:run_for_owner →
        # build_owner_portfolio / load_meta_timeseries / get_instrument_meta),
        # and writes only under trend_watch/ (storage.py:save_report,
        # save_state) plus its own run records under bots/ (backend/bots/runs.py,
        # #10477). No Bedrock or MCP grant: without mcp_server_url the
        # investigation step is recorded as not run (agent.py:default_runner).
        self._grant_bucket_access(
            trend_watch_fn,
            bucket=data_bucket,
            allow_read=True,
            allow_put=True,
            allow_list=True,
            list_prefix=lambda_list_prefixes["trend_watch"],
            put_prefix=("trend_watch", BOTS_PREFIX),
        )
        self._grant_timeseries_cache_access(trend_watch_fn, bucket=data_bucket, allow_put=False)
        # Alerts history (#10831): trend_watch/bot.py:TrendWatchBot.run →
        # service.py:run_for_owner(notify=True) → agent/trading_agent.py:
        # send_trade_alert → common/alerts.py:publish_alert.
        self._grant_alerts_history_write(trend_watch_fn, bucket=data_bucket)

        events.Rule(
            self,
            "WeeklyTrendWatchRun",
            # Saturday 06:00 UTC, after Friday's closes are in.
            schedule=events.Schedule.cron(minute="0", hour="6", week_day="SAT"),
            targets=[targets.LambdaFunction(trend_watch_fn)],
        )

        # Scheduled function to fetch and record dividend transactions (issue #2750)
        dividend_code = _lambda.DockerImageCode.from_image_asset(
            str(project_root),
            file="backend/Dockerfile.lambda",
            cmd=["backend.lambda_api.dividend_refresh.lambda_handler"],
        )
        dividend_env = {
            "APP_ENV": env,
            "DATA_BUCKET": bucket_name,
            "DATA_BRANCH": data_branch,
            "TIMESERIES_CACHE_BASE": f"s3://{bucket_name}/timeseries",
            # refresh_dividends() reads/writes via AccountsStore, which reads
            # this env var at import time (backend/common/data_providers.py).
            "WRITABLE_ACCOUNTS_PREFIX": WRITABLE_ACCOUNTS_PREFIX,
            # See the matching comment on refresh_env above: this function's
            # import chain reaches backend.auth's module-level SECRET_KEY check
            # via backend.common.authz too.
            "JWT_SECRET": jwt_secret,
        }
        # Run records for the Bots page (#10477, backend/bots/runner.py).
        dividend_env["BOTS_STORAGE_URI"] = f"s3://{bucket_name}/{BOTS_PREFIX}"
        if data_repo:
            dividend_env["DATA_REPO"] = data_repo

        dividend_log_group = self._lambda_log_group(self, "DividendRefreshLambdaLogGroup")
        dividend_fn = _lambda.DockerImageFunction(
            self,
            "DividendRefreshLambda",
            code=dividend_code,
            environment=dividend_env,
            log_group=dividend_log_group,
            timeout=Duration.minutes(10),
            memory_size=512,
        )

        # DividendRefreshLambda: reads and writes writable-accounts/ only.
        # Audited: dividend_refresh.lambda_handler → refresh_dividends()
        # → S3AccountsStore.iter_transaction_documents()/read_document()/
        # edit_document()/rebuild_portfolio(), all scoped to
        # WRITABLE_ACCOUNTS_PREFIX (backend/common/dividends.py). It does not
        # call list_portfolios()/list_all_unique_tickers(), so unlike
        # PriceRefreshLambda it needs no ListBucket on accounts/. Instrument
        # currency lookups (get_instrument_meta) are get_object calls, not
        # list, so no separate instruments/ list grant is required either.
        self._grant_bucket_access(
            dividend_fn,
            bucket=data_bucket,
            allow_read=True,
            allow_put=True,
            allow_list=True,
            list_prefix=lambda_list_prefixes["dividend_refresh"],
        )

        events.Rule(
            self,
            "DailyDividendRefresh",
            schedule=events.Schedule.cron(minute="0", hour="6"),
            targets=[targets.LambdaFunction(dividend_fn)],
        )

        steward_fn = self._add_data_steward_lambda(
            project_root=project_root,
            data_bucket=data_bucket,
            env=env,
            data_branch=data_branch,
            data_repo=data_repo,
            jwt_secret=jwt_secret,
            mcp_server=mcp_fn,
            mcp_server_url=mcp_server_url,
        )

        decision_journal_fn = self._add_decision_journal_lambda(
            project_root=project_root,
            data_bucket=data_bucket,
            env=env,
            data_branch=data_branch,
            data_repo=data_repo,
            jwt_secret=jwt_secret,
        )

        retirement_readiness_fn = self._add_retirement_readiness_lambda(
            project_root=project_root,
            data_bucket=data_bucket,
            env=env,
            data_branch=data_branch,
            data_repo=data_repo,
            jwt_secret=jwt_secret,
            list_prefixes=lambda_list_prefixes["retirement_readiness"],
        )

        allowance_guardian_fn = self._add_allowance_guardian_lambda(
            project_root=project_root,
            data_bucket=data_bucket,
            env=env,
            data_branch=data_branch,
            data_repo=data_repo,
            jwt_secret=jwt_secret,
        )

        # Scheduled function to email a pension performance report (issue #2758)
        pension_report_code = _lambda.DockerImageCode.from_image_asset(
            str(project_root),
            file="backend/Dockerfile.lambda",
            cmd=["backend.lambda_api.pension_report.lambda_handler"],
        )
        pension_report_env = {
            "APP_ENV": env,
            "DATA_BUCKET": bucket_name,
            "DATA_BRANCH": data_branch,
            "TIMESERIES_CACHE_BASE": f"s3://{bucket_name}/timeseries",
            # Pot-value snapshots persisted for YTD / period-over-period tracking
            # (backend/common/pension_snapshots.py), stored in the same data
            # bucket rather than a dedicated resource.
            "PENSION_SNAPSHOTS_URI": f"s3://{bucket_name}/pension-reports/pension_snapshots.json",
            # See the matching comment on refresh_env above: this function's
            # import chain reaches backend.auth's module-level SECRET_KEY check
            # via backend.common.authz too.
            "JWT_SECRET": jwt_secret,
        }
        # Run records for the Bots page (#10477, backend/bots/runner.py).
        pension_report_env["BOTS_STORAGE_URI"] = f"s3://{bucket_name}/{BOTS_PREFIX}"
        # Lets the bot runner describe and honour the deployed rule's cadence.
        pension_report_env["PENSION_REPORT_CADENCE"] = pension_report_cadence
        if data_repo:
            pension_report_env["DATA_REPO"] = data_repo

        pension_report_log_group = self._lambda_log_group(self, "PensionReportLambdaLogGroup")
        pension_report_fn = _lambda.DockerImageFunction(
            self,
            "PensionReportLambda",
            code=pension_report_code,
            environment=pension_report_env,
            log_group=pension_report_log_group,
            timeout=Duration.minutes(5),
            memory_size=512,
        )

        # PensionReportLambda: read-only on accounts/ (list_portfolios() ->
        # list_plots() needs ListBucket, same reasoning as price_refresh above),
        # plus write access scoped to pension-reports/ (PENSION_SNAPSHOTS_URI
        # above), its bots/ run record and the alerts history object. Scoping the
        # s3:PutObject resource this way (rather than bucket-wide) prevents the
        # Lambda from writing outside its own snapshot path (issue #5013).
        self._grant_bucket_access(
            pension_report_fn,
            bucket=data_bucket,
            allow_read=True,
            allow_put=True,
            allow_list=True,
            list_prefix=lambda_list_prefixes["pension_report"],
            # bots/: its own run record for the Bots page (#10477).
            put_prefix=("pension-reports", BOTS_PREFIX),
        )
        # Alerts history (#10831): lambda_api/pension_report.py:_run_report calls
        # common/alerts.py:publish_sns_alert when it fails to start or for any owner.
        self._grant_alerts_history_write(pension_report_fn, bucket=data_bucket)

        # SES send permission for the pension report email (#5367).
        pension_report_fn.add_to_role_policy(
            iam.PolicyStatement(
                actions=["ses:SendEmail"],
                resources=ses_send_email_resources,
            )
        )

        pension_report_schedule = (
            events.Schedule.cron(minute="0", hour="7", week_day="MON")
            if pension_report_cadence == "weekly"
            else events.Schedule.cron(minute="0", hour="7", day="1")
        )
        events.Rule(
            self,
            "PensionReportRun",
            schedule=pension_report_schedule,
            targets=[targets.LambdaFunction(pension_report_fn)],
        )

        # Scheduled bots digest (#10485, #10501): runs daily so immediate alerts
        # go out every day; each owner's digest is saved and emailed only on
        # their digest day (backend/lambda_api/bots_digest.py::is_due).
        bots_digest_code = _lambda.DockerImageCode.from_image_asset(
            str(project_root),
            file="backend/Dockerfile.lambda",
            cmd=["backend.lambda_api.bots_digest.lambda_handler"],
        )
        bots_digest_env = {
            "APP_ENV": env,
            "DATA_BUCKET": bucket_name,
            "DATA_BRANCH": data_branch,
            "TIMESERIES_CACHE_BASE": f"s3://{bucket_name}/timeseries",
            # Run records (bots/runs/), digest settings (bots/digest_settings.json)
            # and saved digests (bots/digests/) all default to paths under this
            # base (backend/bots/store.py, digest_settings.py, digest_store.py).
            "BOTS_STORAGE_URI": f"s3://{bucket_name}/{BOTS_PREFIX}",
            # SES sender for backend/emails/bots_digest.py, the same identity the
            # ses:SendEmail grant below is scoped to.
            "BOTS_DIGEST_FROM": ses_sender_email,
            # Same backend.auth import-time SECRET_KEY check as pension_report.
            "JWT_SECRET": jwt_secret,
        }
        if data_repo:
            bots_digest_env["DATA_REPO"] = data_repo
        # Admin owners (allowed_emails) also get system-wide items
        # (bots_digest.py::_is_admin_email), as on the backend Lambda.
        if allowed_emails:
            bots_digest_env["ALLOWED_EMAILS"] = allowed_emails

        bots_digest_log_group = self._lambda_log_group(self, "BotsDigestLambdaLogGroup")
        bots_digest_fn = _lambda.DockerImageFunction(
            self,
            "BotsDigestLambda",
            code=bots_digest_code,
            environment=bots_digest_env,
            log_group=bots_digest_log_group,
            timeout=Duration.minutes(5),
            memory_size=512,
        )

        # BotsDigestLambda: reads accounts/ (run_digest → list_portfolios()) and
        # bots/ (run_records.py:RegistryRunRecordSource → runs.list_runs,
        # digest_settings.py:load_settings, digest_store.py:load_latest,
        # digest_delivery.py:_alerted_keys). ListBucket on bots/ makes a
        # not-yet-written digest or settings document a 404, not a 403.
        # PutObject only under bots/digests/ (digest_store.py:save_digest and
        # digest_delivery.py:_save_alerted_keys), plus the alerts history.
        self._grant_bucket_access(
            bots_digest_fn,
            bucket=data_bucket,
            allow_read=True,
            allow_put=True,
            allow_list=True,
            list_prefix=lambda_list_prefixes["bots_digest"],
            put_prefix=f"{BOTS_PREFIX}/digests",
        )
        # Alerts history (#10831): digest_delivery.py:send_immediate_alerts →
        # agent/trading_agent.py:send_trade_alert → common/alerts.py:publish_alert,
        # and bots_digest.py:_report_failure → publish_sns_alert.
        self._grant_alerts_history_write(bots_digest_fn, bucket=data_bucket)
        # SES send for the digest email (emails/bots_digest.py), scoped as #5372.
        bots_digest_fn.add_to_role_policy(
            iam.PolicyStatement(
                actions=["ses:SendEmail"],
                resources=ses_send_email_resources,
            )
        )
        events.Rule(
            self,
            "BotsDigestRun",
            # Daily 07:00 UTC, after the 06:00 dividend refresh.
            schedule=events.Schedule.cron(minute="0", hour="7"),
            targets=[targets.LambdaFunction(bots_digest_fn)],
        )

        # Scheduled function for the monthly plan-drift brief (issue #10475).
        plan_brief_code = _lambda.DockerImageCode.from_image_asset(
            str(project_root),
            file="backend/Dockerfile.lambda",
            cmd=["backend.lambda_api.plan_brief.lambda_handler"],
        )
        # New outbound email is opt-in: `-c plan_brief_send_email=true`
        # emails each owner their brief; briefs are saved either way.
        plan_brief_send_email = str(
            self.node.try_get_context("plan_brief_send_email")
            if self.node.try_get_context("plan_brief_send_email") is not None
            else os.getenv("PLAN_BRIEF_SEND_EMAIL", "false")
        ).lower()
        plan_brief_env = {
            "APP_ENV": env,
            "DATA_BUCKET": bucket_name,
            "DATA_BRANCH": data_branch,
            "TIMESERIES_CACHE_BASE": f"s3://{bucket_name}/timeseries",
            "PLAN_BRIEFS_URI": f"s3://{bucket_name}/{PLAN_BRIEFS_PREFIX}",
            # The brief reports how the stored retirement verdict moved
            # (#12079); GetObject comes from the bucket-wide read grant below.
            "PLAN_VERDICTS_URI": f"s3://{bucket_name}/{PLAN_VERDICTS_PREFIX}",
            "PLAN_BRIEF_SEND_EMAIL": plan_brief_send_email,
            # Plans live in S3 on AWS (#11159); without this load_plan reads the
            # empty /tmp/data/plans and every owner is "no plan" (#10525).
            # GetObject comes from the bucket-wide read grant below.
            "PLANS_URI": f"s3://{bucket_name}/{PLANS_PREFIX}",
            # Same backend.auth import-time SECRET_KEY check as pension_report.
            "JWT_SECRET": jwt_secret,
        }
        if data_repo:
            plan_brief_env["DATA_REPO"] = data_repo
        # Optional: without an MCP server the brief is deterministic only and
        # every review trigger is reported as "can't evaluate".
        plan_brief_mcp_url = self.node.try_get_context("plan_brief_mcp_server_url") or os.getenv(
            "PLAN_BRIEF_MCP_SERVER_URL"
        )
        if plan_brief_mcp_url:
            plan_brief_env["MCP_SERVER_URL"] = plan_brief_mcp_url

        plan_brief_log_group = self._lambda_log_group(self, "PlanBriefLambdaLogGroup")
        plan_brief_fn = _lambda.DockerImageFunction(
            self,
            "PlanBriefLambda",
            code=plan_brief_code,
            environment=plan_brief_env,
            log_group=plan_brief_log_group,
            timeout=Duration.minutes(10),
            memory_size=512,
        )

        # PlanBriefLambda: read-only on account data, plans and stored verdicts
        # (GetObject, plus ListBucket on accounts/, writable-accounts/, plans/
        # and plan_verdicts/ only), and s3:PutObject only under plan_briefs/ -- the
        # brief history it saves (backend/plan_brief/store.py), plus the alerts
        # history object. It never writes plans, allocation policy or accounts.
        self._grant_bucket_access(
            plan_brief_fn,
            bucket=data_bucket,
            allow_read=True,
            allow_put=True,
            allow_list=True,
            list_prefix=lambda_list_prefixes["plan_brief"],
            put_prefix=PLAN_BRIEFS_PREFIX,
        )
        # Alerts history (#10831): lambda_api/plan_brief.py:_run calls
        # common/alerts.py:publish_sns_alert when it fails to start or for any owner.
        self._grant_alerts_history_write(plan_brief_fn, bucket=data_bucket)
        # Only a deploy that turns email on may send it (#10548). Same truthy
        # set as backend/lambda_api/plan_brief.py:_send_email, which reads the
        # PLAN_BRIEF_SEND_EMAIL value set above.
        if plan_brief_send_email.strip() in {"1", "true", "yes"}:
            plan_brief_fn.add_to_role_policy(
                iam.PolicyStatement(
                    actions=["ses:SendEmail"],
                    resources=ses_send_email_resources,
                )
            )
        # Optional recipient list (backend/lambda_api/plan_brief.py
        # _DEFAULT_RECIPIENTS_URI). Without this read the parameter could never
        # be honoured and every owner would be briefed; a missing parameter
        # still means "every owner".
        plan_brief_fn.add_to_role_policy(
            iam.PolicyStatement(
                actions=["ssm:GetParameter"],
                resources=[
                    f"arn:{self.partition}:ssm:{self.region}:{self.account}:parameter/plan-brief-recipients"
                ],
            )
        )
        if plan_brief_mcp_url:
            # The agent's LLM step goes through Bedrock (resolve_chat_provider's AWS default).
            plan_brief_fn.add_to_role_policy(
                iam.PolicyStatement(
                    actions=["bedrock:InvokeModel"],
                    resources=[f"arn:{self.partition}:bedrock:{self.region}::foundation-model/*"],
                )
            )
        events.Rule(
            self,
            "PlanBriefRun",
            # 08:00 UTC on the 1st, an hour after the pension report.
            schedule=events.Schedule.cron(minute="0", hour="8", day="1"),
            targets=[targets.LambdaFunction(plan_brief_fn)],
        )

        # Run now on the Bots page (#10477): the backend Lambda invokes the
        # bot's own Lambda asynchronously (backend/bots/runner.py::dispatch_run)
        # with the run id, rather than running a 10-minute job inside a
        # 90-second API request.
        bot_lambdas = {
            "price-refresh": refresh_alias,
            "trading-agent": agent_fn,
            "dividend-refresh": dividend_fn,
            "pension-report": pension_report_fn,
            "data-steward": steward_fn,
            "trend-watch": trend_watch_fn,
            "decision-journal": decision_journal_fn,
            "retirement-readiness": retirement_readiness_fn,
            "allowance-guardian": allowance_guardian_fn,
        }
        for bot_fn in bot_lambdas.values():
            bot_fn.grant_invoke(backend_fn)
        backend_fn.add_environment(
            "BOT_LAMBDA_FUNCTIONS",
            Stack.of(self).to_json_string(
                {bot_id: bot_fn.function_arn for bot_id, bot_fn in bot_lambdas.items()}
            ),
        )

        # IAM implicit deny covers all other principals; no explicit DENY
        # resource policy is needed (and a StringNotLike list-based DENY
        # would incorrectly lock out these roles too).

        backend_error_alarm = cloudwatch.Alarm(
            self,
            "BackendLambdaErrorAlarm",
            metric=backend_fn.metric_errors(period=Duration.minutes(5)),
            threshold=1,
            evaluation_periods=1,
            treat_missing_data=cloudwatch.TreatMissingData.NOT_BREACHING,
        )

        # HTTP API metrics are emitted per API/stage, not per route. All
        # portfolio-group endpoints (/portfolio-group/{slug} and its
        # /instruments, /sectors, /regions, /exposure, /movers,
        # /instrument/{ticker} sub-resources - see backend/routes/portfolio.py)
        # are registered only via the ANY /{proxy+} catch-all, so
        # $context.routeKey for those requests is always the literal string
        # "ANY /{proxy+}", never the specific method+path. A metric filter
        # keyed on routeKey can therefore never match real portfolio-group
        # traffic; $context.path (the actual request path, logged above)
        # is used instead so failures of this comparatively expensive
        # aggregation endpoint family are not hidden by otherwise healthy API
        # traffic (issue #5494, follow-up from #5491).
        portfolio_group_5xx_metric = logs.MetricFilter(
            self,
            "PortfolioGroup5xxMetricFilter",
            log_group=access_log_group,
            filter_pattern=logs.FilterPattern.literal(
                '{ ($.path = "/portfolio-group*") && ($.status = 5*) }'
            ),
            metric_namespace="AllotMint/BackendApi",
            metric_name="PortfolioGroup5xx",
            metric_value="1",
            default_value=0,
        )
        operational_alerts_topic = sns.Topic(self, "OperationalAlertsTopic")
        if budget_alert_email:
            operational_alerts_topic.add_subscription(
                sns_subscriptions.EmailSubscription(budget_alert_email)
            )
        portfolio_group_5xx_alarm = cloudwatch.Alarm(
            self,
            "PortfolioGroup5xxAlarm",
            metric=portfolio_group_5xx_metric.metric(
                statistic="Sum", period=Duration.minutes(1)
            ),
            threshold=0,
            comparison_operator=cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
            evaluation_periods=2,
            datapoints_to_alarm=2,
            treat_missing_data=cloudwatch.TreatMissingData.NOT_BREACHING,
        )
        portfolio_group_5xx_alarm.add_alarm_action(
            cloudwatch_actions.SnsAction(operational_alerts_topic)
        )

        # refresh_prices() (backend/common/prices.py) logs this ERROR when it
        # finds nothing held or watched -- almost always a discovery failure
        # (#8805) -- but the Lambda still succeeds, so metric_errors() never
        # sees it. Key the alarm off the log line itself (#8932). The quoted
        # phrase must stay in sync with that log message.
        price_refresh_empty_metric = logs.MetricFilter(
            self,
            "PriceRefreshEmptyUniverseMetricFilter",
            log_group=refresh_log_group,
            filter_pattern=logs.FilterPattern.literal('"Price refresh universe is empty"'),
            metric_namespace="AllotMint/PriceRefresh",
            metric_name="EmptyUniverse",
            metric_value="1",
            default_value=0,
        )
        price_refresh_empty_alarm = cloudwatch.Alarm(
            self,
            "PriceRefreshEmptyUniverseAlarm",
            metric=price_refresh_empty_metric.metric(statistic="Sum", period=Duration.minutes(5)),
            threshold=1,
            comparison_operator=cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
            evaluation_periods=1,
            treat_missing_data=cloudwatch.TreatMissingData.NOT_BREACHING,
        )
        price_refresh_empty_alarm.add_alarm_action(
            cloudwatch_actions.SnsAction(operational_alerts_topic)
        )

        budget_notification = None
        if budget_alert_email:
            budget_notification = budgets.CfnBudget.NotificationWithSubscribersProperty(
                notification=budgets.CfnBudget.NotificationProperty(
                    notification_type="ACTUAL",
                    comparison_operator="GREATER_THAN",
                    threshold=80,
                    threshold_type="PERCENTAGE",
                ),
                subscribers=[
                    budgets.CfnBudget.SubscriberProperty(
                        subscription_type="EMAIL", address=budget_alert_email
                    )
                ],
            )

        budgets.CfnBudget(
            self,
            "MonthlyCostBudget",
            budget=budgets.CfnBudget.BudgetDataProperty(
                budget_type="COST",
                budget_limit=budgets.CfnBudget.SpendProperty(
                    amount=budget_limit_usd,
                    unit="USD",
                ),
                time_unit="MONTHLY",
                budget_name=f"{self.stack_name}-monthly-budget",
            ),
            notifications_with_subscribers=[budget_notification] if budget_notification else None,
        )

        CfnOutput(
            self,
            "BackendApiUrl",
            value=backend_api.api_endpoint,
            export_name=BACKEND_API_URL_EXPORT,
        )
        CfnOutput(self, "DataBucketName", value=data_bucket.bucket_name)
        CfnOutput(self, "DataSyncRoleArn", value=data_sync.role.role_arn)
        CfnOutput(self, "BackendLambdaLogGroupName", value=backend_log_group.log_group_name)
        CfnOutput(self, "PriceRefreshLambdaLogGroupName", value=refresh_log_group.log_group_name)
        CfnOutput(self, "TradingAgentLambdaLogGroupName", value=agent_log_group.log_group_name)
        CfnOutput(
            self,
            "PensionReportLambdaLogGroupName",
            value=pension_report_log_group.log_group_name,
        )
        CfnOutput(
            self,
            "BotsDigestLambdaLogGroupName",
            value=bots_digest_log_group.log_group_name,
        )
        CfnOutput(self, "BackendLambdaErrorAlarmName", value=backend_error_alarm.alarm_name)
        CfnOutput(
            self,
            "PortfolioGroup5xxAlarmName",
            value=portfolio_group_5xx_alarm.alarm_name,
        )
        CfnOutput(
            self,
            "PriceRefreshEmptyUniverseAlarmName",
            value=price_refresh_empty_alarm.alarm_name,
        )
