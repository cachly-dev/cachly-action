#!/usr/bin/env python3
"""U1 Scheibe 1: ein Hinweis mit hoechstens 3 Team-Lektionen im Pull Request.

Nur Standardbibliothek. Gelesen wird die Ereignisdatei von GitHub
(GITHUB_EVENT_PATH), nie ein Eingabefeld: Privatheit des Repos und Herkunft des
PR duerfen nicht per Workflow-Eingabe gesetzt werden.

Ablauf, in dieser Reihenfolge, jeder Fehler endet mit Exit 0 (fail-open):
  1. Repo nicht privat           -> Ende, kein Aufruf irgendwo
  2. PR aus einem Fork           -> Ende, kein Aufruf irgendwo
  3. Label no-cachly             -> ein Zaehl-Aufruf an cachly (opt_out), alten Hinweis loeschen, Ende
  4. Aufruf POST .../pr-note, Zeitgrenze 5 s
  5. Antwort ohne Lektionen      -> alten Hinweis loeschen, sonst nichts
  6. Antwort mit Lektionen       -> Kommentar mit Marke anlegen oder aktualisieren

Im Log stehen nur Zahlen und Gruende, nie Titel, Text oder Lektionen.
Umgebung: CACHLY_API_KEY, CACHLY_API_URL, CACHLY_INSTANCE_ID, GH_TOKEN,
GITHUB_REPOSITORY, GITHUB_EVENT_PATH, GITHUB_API_URL (optional).
"""
import json
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))  # auch mit python -I
import refusal  # noqa: E402

MARKER = "<!-- cachly-u1-pr-note -->"
OPT_OUT_LABEL = "no-cachly"
CACHLY_TIMEOUT = 5.0   # Sekunden, Aufruf an cachly
GITHUB_TIMEOUT = 8.0   # Sekunden je Aufruf an GitHub
HARD_LIMIT = 40.0      # Notbremse fuer den ganzen Lauf
MAX_LESSONS = 3
MAX_FILES = 300
REPO_FORMAT = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")


def fusszeile(repo):
    """Fuss des Hinweises. Der X-Ray-Link nur bei sauberem Repo-Namen (owner/name)."""
    teile = ["Shared team memory, hosted in the EU. Add label `no-cachly` to silence"]
    if REPO_FORMAT.match(repo or ""):
        teile.append("[X-Ray of this repo](https://cachly.dev/roentgen/%s)" % repo)
    teile.append("[Connect your editor](https://cachly.dev)")
    return "<sub>" + " · ".join(teile) + "</sub>"


def log(msg):
    print("cachly team-note: " + msg, flush=True)


def ende(grund):
    log(grund)
    sys.exit(0)


def schutz_vor_haengen():
    """Beendet den Lauf mit Exit 0, falls etwas wider Erwarten haengt."""
    def abbruch():
        log("hard limit reached, giving up (non-blocking)")
        os._exit(0)
    t = threading.Timer(HARD_LIMIT, abbruch)
    t.daemon = True
    t.start()


# ---------------------------------------------------------------- Entschaerfen

_SCHEMA = re.compile(r"(?i)\b(?:https?|ftp)://")
_WWW = re.compile(r"(?i)\bwww\.")
_NUMMER = re.compile(r"#(?=\d)")


def entschaerfen(text, maxlen):
    """Macht Lektionstext harmlos fuer Markdown auf GitHub.

    Kein Erwaehnen (@), kein HTML (<, >), keine Links (Schema, www, [..](..)),
    keine Verweise auf Tickets (#123), keine Code-Zaeune. Dann kuerzen.
    """
    if not isinstance(text, str):
        return ""
    s = " ".join(text.split())
    s = s.replace("@", "＠")
    s = s.replace("<", "‹").replace(">", "›")
    s = s.replace("[", "(").replace("]", ")")
    s = s.replace("`", "'")
    s = _SCHEMA.sub("", s)
    s = _WWW.sub("www ", s)
    s = _NUMMER.sub("＃", s)
    if len(s) > maxlen:
        s = s[: maxlen - 3].rstrip() + "..."
    return s


def zeile(l):
    topic = entschaerfen(l.get("topic"), 120) or "lesson"
    text = entschaerfen(l.get("text"), 200)
    datei = entschaerfen(l.get("file"), 200)
    autor = entschaerfen(l.get("author"), 60)
    datum = entschaerfen(l.get("date"), 10)
    out = "- `" + topic + "`"
    if text:
        out += ": " + text
    teile = []
    if datei:
        teile.append("file `" + datei + "`")
    if autor:
        teile.append("by " + autor)
    if datum:
        teile.append(datum)
    if l.get("confirmed") is True:
        teile.append("confirmed")
    if teile:
        out += " (" + ", ".join(teile) + ")"
    return out


def kommentar_text(lektionen, repo):
    n = len(lektionen)
    kopf = "**Your team has run into this before** (%d lesson%s)" % (n, "" if n == 1 else "s")
    return "\n".join([MARKER, kopf, ""] + [zeile(l) for l in lektionen] + ["", fusszeile(repo)])


# ------------------------------------------------------------------- Netzwerk

def aufruf(methode, url, token, body=None, timeout=GITHUB_TIMEOUT, extra=None):
    """Gibt (status, geparstes JSON oder None) zurueck. Wirft bei Netzfehlern."""
    daten = None if body is None else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(url, data=daten, method=methode)
    req.add_header("Authorization", "Bearer " + token)
    req.add_header("Accept", "application/vnd.github+json")
    if daten is not None:
        req.add_header("Content-Type", "application/json")
    for k, v in (extra or {}).items():
        req.add_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            roh = r.read()
            status = r.status
    except urllib.error.HTTPError as e:
        return e.code, None
    try:
        return status, json.loads(roh.decode("utf-8")) if roh else None
    except ValueError:
        return status, None


def geaenderte_dateien(gh, repo, nummer, token):
    out = []
    for seite in (1, 2, 3):
        try:
            status, d = aufruf("GET", "%s/repos/%s/pulls/%s/files?per_page=100&page=%d" % (gh, repo, nummer, seite), token)
        except Exception:
            break
        if status != 200 or not isinstance(d, list):
            break
        out += [f.get("filename", "") for f in d if isinstance(f, dict) and f.get("filename")]
        if len(d) < 100 or len(out) >= MAX_FILES:
            break
    return out[:MAX_FILES]


def alter_hinweis(gh, repo, nummer, token):
    """Nummer des Kommentars mit Marke oder None. Wirft bei Netzfehlern."""
    for seite in (1, 2, 3):
        status, d = aufruf("GET", "%s/repos/%s/issues/%s/comments?per_page=100&page=%d" % (gh, repo, nummer, seite), token)
        if status != 200 or not isinstance(d, list):
            return None
        for c in d:
            if not isinstance(c, dict) or MARKER not in (c.get("body") or ""):
                continue
            user = c.get("user")
            if isinstance(user, dict) and user.get("type") not in (None, "Bot"):
                continue
            return c.get("id")
        if len(d) < 100:
            break
    return None


def lektionen_holen(api, inst, key, anfrage):
    daten = json.dumps(anfrage).encode("utf-8")
    req = urllib.request.Request("%s/api/v1/instances/%s/pr-note" % (api.rstrip("/"), inst), data=daten, method="POST")
    req.add_header("Authorization", "Bearer " + key)
    req.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(req, timeout=CACHLY_TIMEOUT) as r:
        d = json.loads(r.read().decode("utf-8"))
    if not isinstance(d, dict) or not isinstance(d.get("lessons"), list):
        raise ValueError("unexpected response shape")
    return [l for l in d["lessons"] if isinstance(l, dict)][:MAX_LESSONS], str(d.get("reason", ""))


def absage(e):
    """Sagt, warum cachly keine Lektionen schickte: dieselben Saetze wie in den anderen Schritten (refusal.py).

    Bis 1.2.0 hiess alles "cachly not reachable or answered nonsense", auch ein abgelehnter Schluessel.
    """
    antwort = {}
    if isinstance(e, urllib.error.HTTPError):
        status = str(e.code)
        try:
            antwort = json.loads(e.read().decode("utf-8", "replace"))
        except (ValueError, OSError):
            pass
    elif isinstance(e, TimeoutError) or isinstance(getattr(e, "reason", None), TimeoutError):
        status = "timeout"
    else:
        status = "200" if isinstance(e, ValueError) else "000"
    refusal.zeige("Team note skipped", *refusal.satz(status, antwort))
    sys.exit(0)


# ----------------------------------------------------------------------- Lauf

def lauf():
    schutz_vor_haengen()
    key = os.environ.get("CACHLY_API_KEY", "")
    inst = os.environ.get("CACHLY_INSTANCE_ID", "")
    api = os.environ.get("CACHLY_API_URL", "") or "https://api.cachly.dev"
    token = os.environ.get("GH_TOKEN", "")
    repo = os.environ.get("GITHUB_REPOSITORY", "")
    gh = (os.environ.get("GITHUB_API_URL") or "https://api.github.com").rstrip("/")
    pfad = os.environ.get("GITHUB_EVENT_PATH", "")

    try:
        with open(pfad, encoding="utf-8") as f:
            ereignis = json.load(f)
    except Exception:
        ende("no readable event file, skipping")
    if not isinstance(ereignis, dict):
        ende("unexpected event file, skipping")

    # 1. Nur private Repos. Quelle ist das Ereignis von GitHub, kein Eingabefeld.
    rep = ereignis.get("repository")
    if not isinstance(rep, dict) or rep.get("private") is not True:
        ende("repository is not private, skipping")

    pr = ereignis.get("pull_request")
    if not isinstance(pr, dict) or not pr.get("number"):
        ende("not a pull_request event, skipping")

    # 2. Fork: der Schluessel des Basis-Repos gehoert nicht in einen fremden PR.
    kopf = (pr.get("head") or {}).get("repo")
    if not isinstance(kopf, dict) or kopf.get("fork") is True or (kopf.get("full_name") or "") != (rep.get("full_name") or repo):
        ende("pull request comes from a fork, skipping")

    if not key or not inst:
        refusal.main(["keys", "Team note skipped"])
        sys.exit(0)
    if not token or not repo:
        ende("github-token or repository missing, skipping")

    nummer = pr["number"]
    labels = [l.get("name") for l in (pr.get("labels") or []) if isinstance(l, dict)]
    abgewaehlt = OPT_OUT_LABEL in labels

    # 3. Dateien nur holen, wenn der Hinweis auch kommen darf.
    dateien = [] if abgewaehlt else geaenderte_dateien(gh, repo, nummer, token)

    anfrage = {
        "title": (pr.get("title") or "")[:300],
        "body": (pr.get("body") or "")[:1200],
        "changed_files": dateien,
        "repo_private": True,
        "opt_out": abgewaehlt,
    }
    try:
        lektionen, grund = lektionen_holen(api, inst, key, anfrage)
    except Exception as e:
        absage(e)

    if abgewaehlt:
        lektionen = []

    try:
        vorhanden = alter_hinweis(gh, repo, nummer, token)
        if not lektionen:
            if vorhanden:
                status, _ = aufruf("DELETE", "%s/repos/%s/issues/comments/%s" % (gh, repo, vorhanden), token)
                log("old note removed (status %s), reason=%s" % (status, grund or "-"))
            else:
                log("silent, reason=%s" % (grund or "-"))
            return
        text = kommentar_text(lektionen, repo)
        if vorhanden:
            status, _ = aufruf("PATCH", "%s/repos/%s/issues/comments/%s" % (gh, repo, vorhanden), token, {"body": text})
            log("note updated (status %s), lessons=%d" % (status, len(lektionen)))
        else:
            status, _ = aufruf("POST", "%s/repos/%s/issues/%s/comments" % (gh, repo, nummer), token, {"body": text})
            log("note posted (status %s), lessons=%d" % (status, len(lektionen)))
    except Exception:
        ende("github not reachable, skipping")


if __name__ == "__main__":
    try:
        lauf()
    except SystemExit:
        raise
    except Exception:
        log("unexpected error, skipping (non-blocking)")
    sys.exit(0)
