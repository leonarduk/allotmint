"""Alert evaluation and user threshold management.

This module evaluates metric drift against user configurable thresholds. If
an observed value deviates from a baseline by more than the configured
percentage an alert is published through :mod:`backend.common.alerts`.

User thresholds and web push subscriptions are persisted via a tiny JSON
object stored in a configurable backend (local file, S3 object or AWS
Parameter Store).  Local file storage keeps tests and development
environments lightweight while production deployments can point to managed
AWS services.

Thresholds are fractions (0.1 is 10%) saved under the signed-in identity
(Alert Settings). The daily cost-basis check (#12080) applies an owner's
threshold through :func:`owner_threshold`: the one saved under the owner's
email, else under the owner id, else :data:`DEFAULT_THRESHOLD_PCT`.
"""

from __future__ import annotations

import json
import logging
import math
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, Iterable, List, Optional

from backend.common.alert_trigger_store import owner_identities
from backend.common.alerts import publish_alert

#: Holdings this far from cost are flagged for an owner who has saved no
#: threshold: the fixed check used before #12080 made it per owner.
DEFAULT_THRESHOLD_PCT = 0.10

# S3 object keys used to store alert data
_THRESHOLDS_KEY = "alerts/alert_thresholds.json"
_SUBSCRIPTIONS_KEY = "alerts/push_subscriptions.json"

from backend.common.storage import get_storage
from backend.config import config
from backend.logging_setup import sanitise_log_value

logger = logging.getLogger(__name__)

# Storage locations for thresholds and push subscriptions.  URIs may point to
# ``file://`` paths, ``s3://`` objects or ``ssm://`` parameters.
_DEFAULT_SETTINGS_URI = (
    f"file://{(config.repo_root or Path(__file__).resolve().parents[1]) / 'data' / 'alert_thresholds.json'}"
)
_DEFAULT_SUBSCRIPTIONS_URI = (
    f"file://{(config.repo_root or Path(__file__).resolve().parents[1]) / 'data' / 'push_subscriptions.json'}"
)

try:
    _SETTINGS_STORAGE = get_storage(os.getenv("ALERT_THRESHOLDS_URI", _DEFAULT_SETTINGS_URI))
except Exception as exc:  # pragma: no cover - configuration errors
    logger.error("Failed to initialize settings storage: %s", sanitise_log_value(exc))
    _SETTINGS_STORAGE = get_storage(_DEFAULT_SETTINGS_URI)

try:
    _SUBSCRIPTIONS_STORAGE = get_storage(os.getenv("PUSH_SUBSCRIPTIONS_URI", _DEFAULT_SUBSCRIPTIONS_URI))
except Exception as exc:  # pragma: no cover - configuration errors
    logger.error("Failed to initialize subscriptions storage: %s", sanitise_log_value(exc))
    _SUBSCRIPTIONS_STORAGE = get_storage(_DEFAULT_SUBSCRIPTIONS_URI)

# In-memory cache of settings
_USER_THRESHOLDS: Dict[str, float] = {}
_SETTINGS_LOADED: bool = False

# In-memory cache of push subscriptions
_PUSH_SUBSCRIPTIONS: Dict[str, Dict] = {}
_SUBSCRIPTIONS_LOADED: bool = False


def _s3_client():
    """Return an S3 client or ``None`` when unavailable."""
    try:  # pragma: no cover - optional dependency
        import boto3  # type: ignore
    except Exception:
        logger.error("boto3 not installed; S3 unavailable")
        return None
    try:
        return boto3.client("s3")
    except Exception:  # pragma: no cover - client creation failure
        logger.exception("Failed to create S3 client")
        return None


def _data_bucket() -> Optional[str]:
    """Return the configured data bucket or ``None`` if unset."""
    return os.getenv("DATA_BUCKET")


def _parse_thresholds(data: Dict) -> Dict[str, float]:
    """Return ``data`` with only valid float threshold values."""
    valid: Dict[str, float] = {}
    for key, value in data.items():
        try:
            valid[key] = float(value)
        except (TypeError, ValueError):
            logger.warning("Invalid threshold value %r for %s", value, sanitise_log_value(key))
    return valid


def _parse_subscriptions(data: Dict) -> Dict[str, Dict]:
    """Return ``data`` containing only valid subscription entries."""
    valid: Dict[str, Dict] = {}
    for user, sub in data.items():
        if isinstance(sub, dict):
            valid[user] = sub
        else:
            logger.warning("Push subscription for %s invalid: %r", sanitise_log_value(user), sub)
    return valid


def _s3_error_code(exc: Exception) -> Optional[str]:
    """Return an AWS-style error code from ``exc`` when one is present."""
    response = getattr(exc, "response", {}) or {}
    error = response.get("Error", {})
    if not isinstance(error, dict):
        return None
    code = error.get("Code")
    return code if isinstance(code, str) else None


def ensure_alert_settings_loaded() -> None:
    """Ensure the in-memory threshold cache has attempted its lazy load."""
    _load_settings()


def _load_settings() -> None:
    """Load threshold settings into memory from configured storage."""
    global _USER_THRESHOLDS, _SETTINGS_LOADED
    if _SETTINGS_LOADED or _USER_THRESHOLDS:
        return
    bucket = _data_bucket()
    if bucket:
        s3 = _s3_client()
        if s3:
            try:
                obj = s3.get_object(Bucket=bucket, Key=_THRESHOLDS_KEY)
                data = json.loads(obj["Body"].read().decode())
                if isinstance(data, dict):
                    _USER_THRESHOLDS = _parse_thresholds(data)
                _SETTINGS_LOADED = True
                return
            except Exception as exc:
                if _s3_error_code(exc) == "NoSuchKey":
                    _SETTINGS_LOADED = True
                    return
                logger.exception("Failed to load alert thresholds from S3")
    try:
        data = _SETTINGS_STORAGE.load()
    except Exception as exc:  # pragma: no cover - storage backend failures
        logger.warning("Failed to load user thresholds: %s", sanitise_log_value(exc))
        _USER_THRESHOLDS = {}
        _SETTINGS_LOADED = True
        return
    if not isinstance(data, dict):
        logger.warning("User thresholds data malformed: %r", data)
        _USER_THRESHOLDS = {}
        _SETTINGS_LOADED = True
        return
    _USER_THRESHOLDS = _parse_thresholds(data)
    _SETTINGS_LOADED = True


def ensure_push_subscriptions_loaded() -> None:
    """Ensure the in-memory push subscription cache has attempted its lazy load."""
    _load_subscriptions()


def _load_subscriptions() -> None:
    """Load push subscription data into memory from configured storage."""
    global _PUSH_SUBSCRIPTIONS, _SUBSCRIPTIONS_LOADED
    if _SUBSCRIPTIONS_LOADED or _PUSH_SUBSCRIPTIONS:
        return
    bucket = _data_bucket()
    if bucket:
        s3 = _s3_client()
        if s3:
            try:
                obj = s3.get_object(Bucket=bucket, Key=_SUBSCRIPTIONS_KEY)
                data = json.loads(obj["Body"].read().decode())
                if isinstance(data, dict):
                    _PUSH_SUBSCRIPTIONS = _parse_subscriptions(data)
                _SUBSCRIPTIONS_LOADED = True
                return
            except Exception as exc:
                if _s3_error_code(exc) == "NoSuchKey":
                    _SUBSCRIPTIONS_LOADED = True
                    return
                logger.exception("Failed to load push subscriptions from S3")
    try:
        data = _SUBSCRIPTIONS_STORAGE.load()
    except Exception as exc:  # pragma: no cover - storage backend failures
        logger.warning("Failed to load push subscriptions: %s", sanitise_log_value(exc))
        _PUSH_SUBSCRIPTIONS = {}
        _SUBSCRIPTIONS_LOADED = True
        return
    if not isinstance(data, dict):
        logger.warning("Push subscriptions data malformed: %r", data)
        _PUSH_SUBSCRIPTIONS = {}
        _SUBSCRIPTIONS_LOADED = True
        return
    _PUSH_SUBSCRIPTIONS = _parse_subscriptions(data)
    _SUBSCRIPTIONS_LOADED = True


def _save_settings() -> None:
    """Persist in-memory settings to configured storage."""
    bucket = _data_bucket()
    if bucket:
        s3 = _s3_client()
        if s3:
            try:
                try:
                    obj = s3.get_object(Bucket=bucket, Key=_THRESHOLDS_KEY)
                    current = json.loads(obj["Body"].read().decode())
                except Exception:
                    current = {}
                current.update(_USER_THRESHOLDS)
                s3.put_object(
                    Bucket=bucket,
                    Key=_THRESHOLDS_KEY,
                    Body=json.dumps(current),
                )
                _USER_THRESHOLDS.update(_parse_thresholds(current))
                return
            except Exception:
                logger.exception("Failed to persist alert thresholds to S3")
    try:
        _SETTINGS_STORAGE.save(_USER_THRESHOLDS)
    except Exception as exc:  # pragma: no cover - storage backend failures
        # Persistence failure should not block alerting
        logger.error("Failed to save user thresholds to persistent storage: %s", sanitise_log_value(exc))


def _save_subscriptions() -> None:
    """Persist push subscriptions to configured storage."""
    bucket = _data_bucket()
    if bucket:
        s3 = _s3_client()
        if s3:
            try:
                try:
                    obj = s3.get_object(Bucket=bucket, Key=_SUBSCRIPTIONS_KEY)
                    current = json.loads(obj["Body"].read().decode())
                except Exception:
                    current = {}
                current.update(_PUSH_SUBSCRIPTIONS)
                s3.put_object(
                    Bucket=bucket,
                    Key=_SUBSCRIPTIONS_KEY,
                    Body=json.dumps(current),
                )
                _PUSH_SUBSCRIPTIONS.update(current)
                return
            except Exception:
                logger.exception("Failed to persist push subscriptions to S3")
    try:
        _SUBSCRIPTIONS_STORAGE.save(_PUSH_SUBSCRIPTIONS)
    except Exception as exc:  # pragma: no cover - storage backend failures
        logger.error("Failed to save push subscriptions to persistent storage: %s", sanitise_log_value(exc))


def get_user_threshold(user: str, default: float = DEFAULT_THRESHOLD_PCT) -> float:
    """Return threshold percentage for ``user`` or ``default`` if unset."""
    _load_settings()
    return _USER_THRESHOLDS.get(user, default)


def set_user_threshold(user: str, threshold: float) -> None:
    """Set the threshold percentage for ``user`` and persist it."""
    _load_settings()
    _USER_THRESHOLDS[user] = float(threshold)
    _save_settings()


def normalise_threshold(value: object) -> Optional[float]:
    """``value`` as a fraction from 0 to 1, or ``None`` when it is not a usable threshold.

    Saves made before #12080 came from a box labelled "%" that posted the
    typed number, so a stored value above 1 is read as a percentage (10 is 10%).
    A value from 0 to 1 is read as the fraction the page saves now, so an old
    save of 1 (meant as 1%) reads as 100%. The two cannot be told apart, and
    those old saves were never applied to any alert.
    """
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    if not math.isfinite(number) or number < 0:
        return None
    if number > 1:
        number /= 100.0
    return number if number <= 1 else None


def owner_threshold(owner: str, email: Optional[str]) -> float:
    """The cost-basis alert threshold (a fraction; 0 is off) that applies to ``owner``."""
    _load_settings()
    # Not get_user_threshold: identities match case-insensitively here, and an
    # unset identity must fall through to the next one rather than to the default.
    saved = {str(key).strip().lower(): value for key, value in _USER_THRESHOLDS.items()}
    for identity in owner_identities(owner, email):
        value = normalise_threshold(saved.get(identity))
        if value is not None:
            return value
    return DEFAULT_THRESHOLD_PCT


def owners_for_identity(identity: str) -> List[str]:
    """Owners whose alerts ``identity``'s saved settings apply to (see :func:`owner_identities`)."""
    from backend.common.data_loader import list_plots

    wanted = identity.strip().lower()
    if not wanted:
        return []
    # list_plots(current_user=...) lists every portfolio the identity may see,
    # including ones it only views. Keeping only plots whose owner email or id
    # is the identity drops those: a viewer's identity never matches them.
    return sorted(
        plot.owner for plot in list_plots(current_user=identity) if wanted in owner_identities(plot.owner, plot.email)
    )


def set_user_push_subscription(user: str, subscription: Dict) -> None:
    """Store ``subscription`` information for ``user``."""
    _load_subscriptions()
    _PUSH_SUBSCRIPTIONS[user] = subscription
    _save_subscriptions()


def remove_user_push_subscription(user: str) -> None:
    """Remove push subscription for ``user`` if present."""
    _load_subscriptions()
    if user in _PUSH_SUBSCRIPTIONS:
        del _PUSH_SUBSCRIPTIONS[user]
        _save_subscriptions()


def get_user_push_subscription(user: str) -> Optional[Dict]:
    """Return push subscription for ``user`` if configured."""
    _load_subscriptions()
    return _PUSH_SUBSCRIPTIONS.get(user)


def iter_push_subscriptions() -> Iterable[Dict]:
    """Iterate over stored push subscription dicts."""
    _load_subscriptions()
    return list(_PUSH_SUBSCRIPTIONS.values())


def send_push_notification(message: str) -> None:
    """Send ``message`` to all registered push subscriptions.

    Uses ``pywebpush`` when available.  When push is not available the message
    is published via SNS/email using :func:`publish_alert`.
    """

    subscriptions = list(iter_push_subscriptions())
    if not subscriptions:
        publish_alert({"message": message})
        return

    vapid_key = os.getenv("VAPID_PRIVATE_KEY")
    vapid_email = os.getenv("VAPID_EMAIL")
    if not (vapid_key and vapid_email):
        logger.info("VAPID credentials not configured; falling back to SNS")
        publish_alert({"message": message})
        return

    try:
        from pywebpush import webpush  # type: ignore
    except Exception:  # pragma: no cover - optional dependency
        logger.info("pywebpush not installed; falling back to SNS")
        publish_alert({"message": message})
        return

    sent = False
    for sub in subscriptions:
        try:
            webpush(
                subscription_info=sub,
                data=message,
                vapid_private_key=vapid_key,
                vapid_claims={"sub": f"mailto:{vapid_email}"},
            )
            sent = True
        except Exception as exc:  # pragma: no cover - network errors
            logger.warning("Web push failed: %s", sanitise_log_value(exc))

    if not sent:
        publish_alert({"message": message})


@dataclass
class EvaluationResult:
    """Result information returned by :func:`evaluate_drift`."""

    triggered: bool
    drift_pct: float


def evaluate_drift(
    user: str,
    baseline: float,
    value: float,
    *,
    threshold: Optional[float] = None,
    metric: str = "value",
) -> EvaluationResult:
    """Check for drift beyond ``threshold`` and publish an alert when exceeded.

    Parameters
    ----------
    user:
        Identifier for the user whose threshold should be applied.
    baseline:
        Reference value to compare against.
    value:
        Observed value.
    threshold:
        Optional override for the threshold percentage.
    metric:
        Name of the metric; used only for alert message formatting.
    """

    if baseline == 0:
        return EvaluationResult(False, 0.0)

    threshold = threshold if threshold is not None else get_user_threshold(user)
    drift_pct = (value - baseline) / baseline

    if abs(drift_pct) >= threshold:
        publish_alert(
            {
                "user": user,
                # Owner-specific: GET /alerts/ only shows it to callers who may see this owner (#11359).
                "owner": user,
                "metric": metric,
                "baseline": baseline,
                "value": value,
                "drift_pct": round(drift_pct, 4),
                "message": f"{metric} drift {drift_pct*100:.2f}% exceeds {threshold*100:.2f}% for {user}",
            }
        )
        return EvaluationResult(True, drift_pct)

    return EvaluationResult(False, drift_pct)
