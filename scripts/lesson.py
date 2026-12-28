#!/usr/bin/env python3
"""Die eine Zeile fuer den Menschen: welche Lektion gespeichert wurde, welche zurueckkamen.

Nur Standardbibliothek. Aufrufe aus action.yml:

  lesson.py saved <antwort>   nach dem Speichern: "cachly: saved 1 lesson (deploy:k8s) · project shop-api"
  lesson.py recalled          liest die Antwort von /scan: "cachly: brought back 3 lessons (deploy:k8s +2)"

Die Zeile steht im Log und auf der Uebersichtsseite des Laufs (GITHUB_STEP_SUMMARY). Nur Gezaehltes;
ohne Treffer keine Zeile. Wortlaut wie bei jedem cachly-Werkzeug, gemeinsame Faelle in
tests/projekt-faelle.json. Fehlt dieses Skript oder bricht es ab, ist nur die Zeile weg: Gespeichert
wird im Schritt selbst.

Umgebung: LESSON_TOPIC, MIN_CONFIDENCE, GITHUB_REPOSITORY, GITHUB_STEP_SUMMARY.
"""
import json
import os
import re
import sys

THEMA_MAX = 60

# Ins Brain schreiben auch andere. Steuerzeichen, dazu alles, was Unicode als unsichtbar fuehrt
# (Nullbreite, Schreibrichtung, Tag-Zeichen): dieselbe Menge wie im MCP-Server (klartext.ts).
_UNSICHTBAR = re.compile(
    "[\x00-\x1f\x7f-\x9f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e"
    "\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\U0001bca0-\U0001bca3\U0001d173-\U0001d17a"
    "\U000e0000-\U000e0fff()]"
)


def projektname():
    """Das Repo, in dem die Action laeuft; bei einem Pull Request das Ziel-Repo. So heisst es auch in der Lektion."""
    return os.environ.get("GITHUB_REPOSITORY", "").split("/")[-1][:48]


def thema(roh):
    """Ein Thema fuer die Anzeige: eine Zeile, nichts Unsichtbares, gekuerzt."""
    rein = _UNSICHTBAR.sub("", re.sub(r"\s+", " ", str(roh or ""))).strip()
    return rein[: THEMA_MAX - 1] + "…" if len(rein) > THEMA_MAX else rein


def lektionen(themen):
    """"3 lessons (docker:layer-cache +2)" """
    n = len(themen)
    erstes = thema(themen[0])
    mehr = " +%d" % (n - 1) if n > 1 else ""
    return "%d lesson%s%s" % (n, "" if n == 1 else "s", " (%s%s)" % (erstes, mehr) if erstes else "")


def geholt(themen):
    return "cachly: brought back " + lektionen(themen) if themen else ""


def gespeichert(name, wo, wartet=False):
    if wartet:
        return "cachly: %s waiting for approval" % lektionen([name])
    return "cachly: saved " + lektionen([name]) + (" · project " + wo if wo else "")


def zeige(zeile):
    if not zeile:
        return
    print(zeile, flush=True)
    ziel = os.environ.get("GITHUB_STEP_SUMMARY")
    if ziel:
        # Als Code: Darin liest GitHub weder Links noch HTML noch Erwaehnungen.
        try:
            with open(ziel, "a", encoding="utf-8", errors="replace") as f:
                f.write("`%s`\n\n" % zeile.replace("`", "'"))
        except OSError:
            pass  # die Zeile steht schon im Log


def lies(text):
    try:
        return json.loads(text)
    except ValueError:
        return None


def main(argv):
    # Ein Thema mit Zeichen, die das Terminal des Runners nicht kennt, darf die Zeile nicht kosten.
    if hasattr(sys.stdout, "reconfigure"):  # ab Python 3.7
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    befehl = argv[0] if argv else ""
    if befehl == "saved":
        with open(argv[1], encoding="utf-8", errors="replace") as f:
            antwort = lies(f.read())
        antwort = antwort if isinstance(antwort, dict) else {}
        # Der Server kann ein blosses "ci:" beim Speichern benennen.
        zeige(gespeichert(antwort.get("topic") or os.environ["LESSON_TOPIC"], projektname(), antwort.get("proposed") is True))
    elif befehl == "recalled":
        antwort = lies(sys.stdin.read())
        treffer = antwort.get("failures") if isinstance(antwort, dict) else None
        try:
            ab = float(os.environ.get("MIN_CONFIDENCE") or 0)
        except ValueError:
            ab = 0.5  # wie im Schritt predict
        zeige(geholt([f.get("topic") for f in treffer or [] if isinstance(f, dict) and float(f.get("confidence") or 0) >= ab]))
    else:
        sys.exit("usage: lesson.py saved <answer.json> | recalled")


if __name__ == "__main__":
    main(sys.argv[1:])
