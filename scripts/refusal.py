#!/usr/bin/env python3
"""Ein Satz im Log, wenn cachly nicht getan hat, was der Schritt wollte: was war, und was in CI zu tun ist.

Nur Standardbibliothek. Aufrufe aus action.yml:

  refusal.py http <schritt> <status>   Antwort auf stdin; status: 401, 500, ... "timeout" oder "000" (nicht erreichbar)
  refusal.py cli <schritt>             Ausgabe des MCP-Servers auf stdin (npx ... learn-git); der Grund steht darin
  refusal.py keys <schritt>            Schluessel oder Brain fehlen

Warum (Kaltstart-Audit, 28.12.2026): Ein abgelehnter Schluessel hiess "API unreachable", und der Rat des MCP-Servers
("npx ... login", "restart your editor") hilft in CI niemandem. Dort braucht es einen neuen Schluessel im Secret.

Muss jemand etwas tun (Schluessel, Tarif, falsches Brain), steht der Satz als Warnung auch auf der Seite des Laufs.
Geht es von selbst vorbei, steht er nur im Log. Der Lauf bleibt in jedem Fall gruen. Dieselben Saetze stehen im
GitLab-Template; dort gibt es diese Datei nicht (tests/kaltstart.test.mjs haelt beide zusammen).
"""
import json
import re
import sys

KEYS = "https://cachly.dev/instances"
SECRETS = "Settings > Secrets and variables > Actions"
NEXT = "The next run tries again."


def satz(status, antwort):
    """(Text, muss jemand handeln?)"""
    d = antwort if isinstance(antwort, dict) else {}
    said = re.sub(r"[\x00-\x1f\x7f-\x9f]+", " ", str(d.get("error") or "")).strip()[:300]
    grund = str(d.get("reason") or "")
    if status == "timeout":
        return "cachly did not answer in time. " + NEXT + " Status: https://cachly.dev/status", False
    if status == "npm":
        return "npm could not load the cachly package from registry.npmjs.org. " + NEXT + " If this stays, the runner may not open that address.", False
    if status in ("", "000"):
        return "Could not reach cachly. " + NEXT + " If this stays, the runner may not open https://api.cachly.dev.", False
    if status == "401":
        return "cachly did not accept the API key (HTTP 401). Create one at %s and save it as the secret CACHLY_API_KEY (%s)." % (KEYS, SECRETS), True
    if status == "402":
        weiter = str(d.get("upgrade_url") or d.get("renew_url") or "")
        weiter = weiter if weiter.startswith("https://cachly.dev/") else "https://cachly.dev/pricing"
        return "%s (HTTP 402) Next step: %s" % (said or "The plan of this Brain does not cover this.", weiter), True
    if status == "403" and grund == "scope_read_only":
        return "This API key can only read (HTTP 403). Create one with write access at %s and save it as the secret CACHLY_API_KEY." % KEYS, True
    if status == "403":
        return "This API key has no access to this Brain (HTTP 403). Check the secret CACHLY_INSTANCE_ID, or take the key of that Brain: %s" % KEYS, True
    if status == "404":
        return "cachly does not know this Brain (HTTP 404). Check the secret CACHLY_INSTANCE_ID: %s" % KEYS, True
    if status == "409":
        return "The Brain is not running (HTTP 409). Start it at %s. %s" % (KEYS, NEXT), True
    if status == "429":
        return "Too many requests or failed sign-ins (HTTP 429). %s If this stays, create a new API key: %s" % (NEXT, KEYS), False
    if status[:1] == "5":
        return "cachly had a problem (HTTP %s). %s Status: https://cachly.dev/status" % (status, NEXT), False
    if status[:1] == "2":
        return "Something on the way answered instead of cachly, for example a proxy. Check that the runner may open https://api.cachly.dev.", True
    return "cachly refused the request (HTTP %s). %s" % (status, said or "Your Brains and keys: " + KEYS), True


def aus_ausgabe(text):
    """Der Status, den der MCP-Server in seiner Ausgabe nennt."""
    m = re.search(r"\((40[13])\)|API error (\d{3})", text)
    if m:
        return m.group(1) or m.group(2)
    if re.search(r"^npm (?:error|ERR!)", text, re.M):  # auch dort steht ETIMEDOUT oder ENOTFOUND, nur gilt es nicht cachly
        return "npm"
    if re.search(r"did not answer within|timed? ?out", text, re.I):
        return "timeout"
    if re.search(r"could not be reached|Could not reach|ECONN|ENOTFOUND|EAI_AGAIN", text):
        return "000"
    return None


def zeige(schritt, text, handeln):
    zeile = "%s: %s This does not fail your workflow." % (schritt, text)
    if handeln:
        print("::warning::" + zeile.replace("%", "%25"), flush=True)
    else:
        print("⚠️  " + zeile, flush=True)


def main(argv):
    for strom in (sys.stdin, sys.stdout):
        if hasattr(strom, "reconfigure"):  # ab Python 3.7
            strom.reconfigure(encoding="utf-8", errors="replace")
    art, schritt = (argv + ["", ""])[:2]
    if art == "http" and len(argv) > 2:
        try:
            antwort = json.loads(sys.stdin.read())
        except ValueError:
            antwort = {}
        zeige(schritt, *satz(argv[2], antwort))
    elif art == "cli":
        text = sys.stdin.read()
        status = aus_ausgabe(text)
        said = re.search(r"API error 402: ([^\n]+)", text)
        if status:
            zeige(schritt, *satz(status, {"error": said.group(1) if said else "", "upgrade_url": "https://cachly.dev/pricing" if said and "limit" in said.group(1) else "https://cachly.dev/setup-ai"}))
        else:
            zeige(schritt, "The reason is in the log above. Your Brains and keys: " + KEYS, True)
    elif art == "keys":
        # Kein ::warning: Pull Requests aus Forks bekommen von GitHub nie Secrets, das waere dort jedes Mal Laerm.
        print("⚠️  %s: api-key / instance-id not configured. Create both at https://cachly.dev/setup-ai and save them as the secrets "
              "CACHLY_API_KEY and CACHLY_INSTANCE_ID (%s). GitHub hides secrets from pull requests of forks. This does not fail your workflow." % (schritt, SECRETS), flush=True)
    else:
        sys.exit("usage: refusal.py http <step> <status> < answer | cli <step> < output | keys <step>")


if __name__ == "__main__":
    main(sys.argv[1:])
