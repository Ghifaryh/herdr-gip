"""Read Cursor and DeepSeek usage for the Estro Usage panel.

Prints one JSON object. Tokens and key values are never printed.
A second Cursor account is another entry in accounts.json with its own
profile folder, after that profile is signed in.
Works on this Windows computer and on a Linux SSH machine.
"""

import base64
import hashlib
import json
import os
import sqlite3
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__)) if "__file__" in globals() else os.getcwd()
ACCOUNTS = os.path.join(HERE, "accounts.json")
TIMEOUT = 12


def roaming(account):
    custom = account.get("appData")
    if custom:
        return custom
    if os.name == "nt":
        return os.environ.get("APPDATA") or os.path.expanduser(r"~\AppData\Roaming")
    return os.environ.get("XDG_CONFIG_HOME") or os.path.join(os.path.expanduser("~"), ".config")


def money(cents):
    return round(int(cents or 0) / 100.0, 2)


def load_accounts():
    try:
        with open(ACCOUNTS, "r", encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, json.JSONDecodeError):
        data = {}
    accounts = data.get("accounts") if isinstance(data, dict) else None
    if not isinstance(accounts, list) or not accounts:
        return [
            {"id": "cursor", "kind": "cursor", "label": "Cursor"},
            {"id": "deepseek", "kind": "deepseek", "label": "DeepSeek"},
        ]
    cleaned = []
    for item in accounts:
        if not isinstance(item, dict):
            continue
        kind = item.get("kind")
        ident = item.get("id")
        if kind not in ("cursor", "deepseek") or not isinstance(ident, str) or not ident:
            continue
        cleaned.append(item)
    return cleaned


def dpapi_unprotect(blob):
    import ctypes
    from ctypes import wintypes

    class Blob(ctypes.Structure):
        _fields_ = [("size", wintypes.DWORD), ("data", ctypes.POINTER(ctypes.c_char))]

    crypt32 = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.LocalFree.argtypes = [ctypes.c_void_p]
    kernel32.LocalFree.restype = ctypes.c_void_p
    buf = ctypes.create_string_buffer(blob, len(blob))
    src = Blob(len(blob), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char)))
    out = Blob()
    if not crypt32.CryptUnprotectData(ctypes.byref(src), None, None, None, None, 0x1, ctypes.byref(out)):
        raise OSError("dpapi")
    try:
        return ctypes.string_at(out.data, out.size)
    finally:
        kernel32.LocalFree(ctypes.cast(out.data, ctypes.c_void_p))


def read_cli_token(appdata):
    dpapi_path = os.path.join(appdata, "cursor", "auth.dpapi")
    if os.path.exists(dpapi_path):
        try:
            with open(dpapi_path, "r", encoding="utf-8") as handle:
                data = json.load(handle)
            if data.get("version") == 1 and data.get("dpapi"):
                secret = json.loads(dpapi_unprotect(base64.b64decode(data["dpapi"])).decode("utf-8"))
                token = secret.get("accessToken")
                if token:
                    return token
        except Exception:
            pass
    json_path = os.path.join(appdata, "cursor", "auth.json")
    if os.path.exists(json_path):
        try:
            with open(json_path, "r", encoding="utf-8") as handle:
                return json.load(handle).get("accessToken") or None
        except Exception:
            return None
    return None


def token_claims(token):
    try:
        part = token.split(".")[1]
        return json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))
    except Exception:
        return {}


def token_expired(token):
    try:
        return float(token_claims(token)["exp"]) <= time.time() + 60
    except Exception:
        return False


def token_fingerprint(token):
    sub = str(token_claims(token).get("sub") or "")
    if not sub:
        return None
    return hashlib.sha256(sub.encode("utf-8")).hexdigest()[:12]


def read_cursor_state(appdata):
    path = os.path.join(appdata, "Cursor", "User", "globalStorage", "state.vscdb")
    meta = {"plan": None, "team": None, "team_id": None, "user_id": None, "snapshot": None}
    if not os.path.exists(path):
        return meta
    try:
        conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=3.0)
        cur = conn.cursor()

        def value(key):
            cur.execute("SELECT value FROM ItemTable WHERE key = ?", (key,))
            row = cur.fetchone()
            return row[0] if row and row[0] else None

        team = value("cursorAuth/cachedTeam")
        if team:
            try:
                parsed = json.loads(team)
                meta["team"] = parsed.get("name")
                meta["team_id"] = parsed.get("teamId")
            except json.JSONDecodeError:
                pass
        plan = value("cursorAuth/stripeMembershipType")
        if plan:
            meta["plan"] = str(plan).capitalize()
        snap = value("aiSettings.enterprisePlanUsageSnapshot")
        if snap:
            try:
                meta["snapshot"] = json.loads(snap)
                meta["team_id"] = meta["team_id"] or meta["snapshot"].get("teamId")
                meta["user_id"] = meta["snapshot"].get("userId")
            except json.JSONDecodeError:
                pass
        conn.close()
    except Exception:
        pass
    return meta


def rpc(token, method, body):
    req = urllib.request.Request(
        f"https://api2.cursor.sh/aiserver.v1.DashboardService/{method}",
        data=json.dumps(body).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "Connect-Protocol-Version": "1",
            "User-Agent": "Cursor/1.0",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
        return json.loads(resp.read().decode("utf-8"))


def models_from(daily):
    grouped = {}
    for item in daily or []:
        name = item.get("category") or "Other"
        slot = grouped.setdefault(name, {"name": name, "spent": 0.0, "tokens": 0})
        slot["spent"] = round(slot["spent"] + money(item.get("spendCents")), 2)
        slot["tokens"] += int(item.get("totalTokens") or 0)
    ranked = sorted(grouped.values(), key=lambda row: (row["spent"], row["tokens"]), reverse=True)
    return ranked[:6]


def snapshot_spend(snapshot):
    if not snapshot or not snapshot.get("charts"):
        return None
    now_ms = time.time() * 1000
    charts = snapshot["charts"]
    chart = next(
        (item for item in charts if item.get("periodStartMs", 0) <= now_ms <= item.get("periodEndMs", 0)),
        charts[-1],
    )
    try:
        body = json.loads(chart.get("response") or "{}")
    except json.JSONDecodeError:
        return None
    start = snapshot.get("periodStartMs") or chart.get("periodStartMs")
    end = snapshot.get("periodEndMs") or chart.get("periodEndMs")
    return {
        "daily": body.get("dailySpend") or [],
        "limit_cents": int(body.get("effectiveLimitCents") or 0),
        "start_ms": start,
        "end_ms": end,
    }


def cycle_fields(start_ms, end_ms):
    if not start_ms or not end_ms:
        return None
    start = int(start_ms) / 1000.0
    end = int(end_ms) / 1000.0
    left = max(0, int((end - time.time()) / 86400))
    return {
        "start": datetime.fromtimestamp(start).strftime("%Y-%m-%d"),
        "end": datetime.fromtimestamp(end).strftime("%Y-%m-%d"),
        "days_left": left,
    }


def cursor_source(account):
    appdata = roaming(account)
    meta = read_cursor_state(appdata)
    token = read_cli_token(appdata)
    fingerprint = token_fingerprint(token) if token else None
    live = None
    error = None
    if token and not token_expired(token):
        try:
            cycle = rpc(token, "GetMonthlyBillingCycle", {})
            start_ms = int(cycle.get("startDateEpochMillis") or 0)
            end_ms = int(cycle.get("endDateEpochMillis") or 0)
            period = rpc(token, "GetCurrentPeriodUsage", {})
            plan = rpc(token, "GetPlanInfo", {}).get("planInfo") or {}
            spend = {}
            if start_ms and end_ms:
                spend = rpc(token, "GetDailySpendByCategory", {
                    "periodStartMs": str(start_ms),
                    "periodEndMs": str(end_ms),
                    "groupBy": "MODEL",
                    "spendType": "ALL",
                })
            usage = period.get("planUsage") or {}
            live = {
                "daily": spend.get("dailySpend") or [],
                "start_ms": start_ms or period.get("billingCycleStart"),
                "end_ms": end_ms or period.get("billingCycleEnd") or plan.get("billingCycleEnd"),
                "plan": plan.get("planName") or meta.get("plan"),
                "spent": money(usage.get("totalSpend")),
                "included": money(usage.get("includedSpend")),
                "bonus": money(usage.get("bonusSpend")),
                "limit": money(usage.get("limit")),
                "auto_percent": usage.get("autoPercentUsed"),
                "api_percent": usage.get("apiPercentUsed"),
                "message": period.get("displayMessage"),
            }
        except urllib.error.HTTPError as exc:
            error = "Cursor sign-in was refused" if exc.code in (401, 403) else f"Cursor returned HTTP {exc.code}"
        except Exception:
            error = "Cursor usage request failed"
    elif token and token_expired(token):
        error = "Cursor login expired. Run agent login."
    elif not token:
        error = "Cursor CLI is not signed in."

    if live:
        limit = live["limit"] or None
        included = live["included"]
        percent = round((included / limit) * 100.0, 1) if limit else None
        remaining = round(max(0.0, limit - included), 2) if limit else None
        return {
            "id": account["id"],
            "kind": "cursor",
            "label": account.get("label") or "Cursor",
            "fingerprint": fingerprint,
            "status": "live",
            "plan": live.get("plan") or meta.get("plan"),
            "team": meta.get("team"),
            "cycle": cycle_fields(live.get("start_ms"), live.get("end_ms")),
            "spent": live["spent"],
            "included": included,
            "bonus": live["bonus"],
            "limit": limit,
            "remaining": remaining,
            "percent": percent,
            "auto_percent": live.get("auto_percent"),
            "api_percent": live.get("api_percent"),
            "message": live.get("message"),
            "models": models_from(live["daily"]),
            "error": None,
        }

    source = snapshot_spend(meta.get("snapshot"))
    if not source:
        return {
            "id": account["id"],
            "kind": "cursor",
            "label": account.get("label") or "Cursor",
            "fingerprint": fingerprint,
            "status": "missing",
            "plan": meta.get("plan"),
            "team": meta.get("team"),
            "error": error or "No Cursor usage found for this account.",
        }

    spent = round(sum(money(item.get("spendCents")) for item in source["daily"]), 2)
    limit = money(source["limit_cents"]) if source["limit_cents"] else None
    remaining = round(max(0.0, limit - spent), 2) if limit else None
    percent = round((spent / limit) * 100.0, 1) if limit else None
    return {
        "id": account["id"],
        "kind": "cursor",
        "label": account.get("label") or "Cursor",
        "fingerprint": fingerprint,
        "status": "offline",
        "plan": meta.get("plan"),
        "team": meta.get("team"),
        "cycle": cycle_fields(source.get("start_ms"), source.get("end_ms")),
        "spent": spent,
        "limit": limit,
        "remaining": remaining,
        "percent": percent,
        "models": models_from(source["daily"]),
        "error": error,
    }


def deepseek_key(account):
    env_name = account.get("env") or "DEEPSEEK_API_KEY"
    value = os.environ.get(env_name)
    if value:
        return value.strip()
    path = account.get("keyFile") or os.path.join(os.path.expanduser("~"), ".deepseek", "api_key")
    try:
        with open(path, "r", encoding="utf-8") as handle:
            text = handle.read().strip()
        return text or None
    except OSError:
        return None


def deepseek_source(account):
    key = deepseek_key(account)
    base = {
        "id": account["id"],
        "kind": "deepseek",
        "label": account.get("label") or "DeepSeek",
    }
    if not key:
        return {**base, "status": "missing", "error": "No DeepSeek key yet. Set DEEPSEEK_API_KEY or add ~/.deepseek/api_key."}
    req = urllib.request.Request(
        "https://api.deepseek.com/user/balance",
        headers={"Authorization": f"Bearer {key}", "Accept": "application/json"},
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
            body = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        return {**base, "status": "error", "error": "DeepSeek sign-in was refused" if exc.code in (401, 403) else f"DeepSeek returned HTTP {exc.code}"}
    except Exception:
        return {**base, "status": "error", "error": "DeepSeek balance request failed"}
    infos = body.get("balance_infos") or []
    first = infos[0] if infos else {}
    return {
        **base,
        "status": "live" if body.get("is_available", True) else "offline",
        "currency": first.get("currency"),
        "balance": first.get("total_balance"),
        "granted": first.get("granted_balance"),
        "topped_up": first.get("topped_up_balance"),
        "error": None,
    }


def main():
    sources = []
    for account in load_accounts():
        if account["kind"] == "cursor":
            sources.append(cursor_source(account))
        else:
            sources.append(deepseek_source(account))
    json.dump({"ok": True, "updated": datetime.now().strftime("%H:%M"), "sources": sources}, sys.stdout)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
