#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Headless tests of the model team (NVIDIA's hosted models working together).

Every test runs the REAL shadow-assistant binary without a window (--ask,
--dump, --set-api-key, --remove-api-key) against tests/mock_nvidia.py, a
stand-in for NVIDIA's API that records every request. Each test has its own
service, home directory and key, so nothing is shared and nothing reaches the
network; the keys are dummies (nvapi-test…).

    team_tests.py [--bin PATH] [--jobs N] [--keep] [--verbose] [--smoke] [TEST...]

--bin defaults to $SHADOW_ASSISTANT_BIN, then <build>/bin/shadow-assistant next
to the <build>/lib of $LD_LIBRARY_PATH, then shadow-assistant on PATH. --smoke
prints SHADOW-SMOKE-OK on success (applications/assistant/smoke-tests.list).
Exit status: 0 all passed, 1 a test failed, 2 setup error.
"""
import argparse
import concurrent.futures
import json
import os
import shutil
import signal
import socket
import stat
import struct
import subprocess
import sys
import tempfile
import time
import traceback
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from mock_nvidia import Behaviour, MockNvidia, short  # noqa: E402

MOCK_ANTHROPIC = os.path.join(HERE, "mock_api.py")

KIMI = "moonshotai/kimi-k3.1-pro"
ULTRA = "nvidia/nemotron-3-ultra-550b-a55b"
MISTRAL = "mistralai/mistral-large-4-1t-a52b"
MINIMAX = "minimaxai/minimax-m3.1-flash"
SUPER_VL = "nvidia/nemotron-3.5-super-vl-120b-a12b"
LAGUNA = "poolside/laguna-xs-2.1"
GEMMA = "google/gemma-4-31b-it"
BOLT = "nvidia/nemotron-3.5-bolt-e4b"
LIGHTNING = "nvidia/nemotron-3.5-lightning-30b-a3b"
STEP = "stepfun-ai/step-5-preview"
GLM = "z-ai/glm-5.3-flash"
MUSE = "meta/muse-glimmer-30b"

# The groups these tests work with, lead first where it matters. They are
# written into every test's conf file (Run.conf), so the built-in lists can
# follow what NVIDIA offers without touching the tests.
CODING = [KIMI, MINIMAX, SUPER_VL, LAGUNA, ULTRA, GEMMA]
AGENTS = [KIMI, BOLT, MINIMAX, SUPER_VL, LIGHTNING, LAGUNA, ULTRA, GEMMA]
CHAT = [MISTRAL, BOLT, SUPER_VL, STEP, GLM, MUSE, LAGUNA, ULTRA]
VISION_FIRST4 = [SUPER_VL, KIMI, STEP, GLM]
VISION = VISION_FIRST4 + [MISTRAL, MUSE, "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning", "nvidia/cosmos-reason2-8b"]
GROUPS = {
    "coding": CODING, "agents": AGENTS, "chat": CHAT, "vision": VISION,
    "lead_coding": [KIMI, ULTRA, MINIMAX, LAGUNA, SUPER_VL],
    "lead_agents": [ULTRA, KIMI, MINIMAX, SUPER_VL, LAGUNA],
    "lead_chat": [MISTRAL, ULTRA, GLM, STEP, SUPER_VL],
}

CHAT_Q = "What is the capital of France?"
CODE_Q = "Write a python function that reverses a string"
TOOL_Q = "Please run a command that prints team-ok"

SAVED_KEY = "nvapi-test-saved-000000000000000000001234"
CONF_KEY = "nvapi-test-conf-0000000000000000000005678"


class Failure(AssertionError):
    pass


def check(cond, msg):
    if not cond:
        raise Failure(msg)


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def png(path, width, height, noise=False):
    """A PNG file written with nothing but zlib: plain colour bands, or noise
    (which no compressor can shrink, the worst case for the size limit)."""
    rows = []
    for y in range(height):
        if noise:
            row = os.urandom(width * 3)
        else:
            row = bytes(((y * 3) % 256, 80, 200)) * width
        rows.append(b"\x00" + row)
    raw = b"".join(rows)

    def chunk(kind, data):
        body = kind + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)

    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
                + chunk(b"IDAT", zlib.compress(raw, 1)) + chunk(b"IEND", b""))


class Suite:
    def __init__(self, binary, workdir, verbose):
        self.bin = binary
        self.work = workdir
        self.verbose = verbose


class Result:
    def __init__(self, proc, events):
        self.rc = proc.returncode
        self.stdout = proc.stdout
        self.stderr = proc.stderr
        self.events = events
        self.turns = [e for e in events if e.get("event") in ("turn", "done")]
        self.done = next((e for e in reversed(events) if e.get("event") == "done"), None)

    def state(self, model, event=None):
        team = (event or self.done)["team"]
        return next((m["state"] for m in team if m["id"] == model), None)


class Run:
    """One isolated run: its own home directory and its own NVIDIA stand-in."""

    def __init__(self, suite, name, behaviour=None, service=True):
        self.suite = suite
        self.dir = tempfile.mkdtemp(prefix=name + "-", dir=suite.work)
        self.home = os.path.join(self.dir, "home")
        self.confdir = os.path.join(self.home, ".config", "shadow")
        os.makedirs(self.confdir)
        self.rt = os.path.join(self.dir, "run")
        os.makedirs(self.rt, mode=0o700)
        self.conf_path = os.path.join(self.confdir, "assistant.conf")
        self.key_path = os.path.join(self.confdir, "assistant.key")
        self.cache_path = os.path.join(self.home, ".cache", "shadow", "assistant-models.json")
        self.mock = MockNvidia(behaviour or Behaviour()).start() if service else None
        self.n = 0
        self.chats_dir = os.path.join(self.home, ".local", "share", "shadow", "assistant")
        self.conf("")

    def close(self):
        if self.mock:
            self.mock.stop()

    def conf(self, text):
        """Write the conf file: 'text', and GROUPS where it does not name its own."""
        lines = [f"{k}={', '.join(v)}" for k, v in GROUPS.items() if f"\n{k}=" not in "\n" + text]
        if "[team]\n" in text:
            text = text.replace("[team]\n", "[team]\n" + "\n".join(lines) + "\n", 1)
        else:
            text += "\n[team]\n" + "\n".join(lines) + "\n"
        with open(self.conf_path, "w") as f:
            f.write(text)

    def save_chat(self, name, messages, days_ago=0):
        """A conversation as an earlier session left it on disk."""
        os.makedirs(self.chats_dir, exist_ok=True)
        when = time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(time.time() - days_ago * 86400))
        title = next((m["content"][:60] for m in messages if m["kind"] == "user"), "New conversation")
        with open(os.path.join(self.chats_dir, name + ".json"), "w") as f:
            json.dump({"id": name, "title": title, "updated": when, "messages": messages}, f)

    def env(self, key="nvapi-test", base=None, extra=None):
        e = {"PATH": "/usr/local/bin:/usr/bin:/bin", "HOME": self.home, "XDG_RUNTIME_DIR": self.rt,
             "LANG": "C.UTF-8", "SHADOW_VOICED": "/nonexistent/shadow-voiced"}
        if key:
            e["SHADOW_ASSISTANT_API_KEY"] = key
        url = base if base is not None else (self.mock.url if self.mock else "")
        if url:
            e["SHADOW_ASSISTANT_BASE_URL"] = url
        build = os.path.dirname(os.path.dirname(self.suite.bin))
        if os.path.isdir(os.path.join(build, "lib")):
            e["LD_LIBRARY_PATH"] = os.path.join(build, "lib")
        if os.path.isdir(os.path.join(build, "qml")):
            e["QML_IMPORT_PATH"] = os.path.join(build, "qml")
        e.update(extra or {})
        return e

    def run(self, args, env=None, stdin=None, timeout=90):
        self.n += 1
        p = subprocess.run([self.suite.bin] + list(args), env=env or self.env(), input=stdin,
                           capture_output=True, text=True, timeout=timeout)
        for name, text in (("stdout", p.stdout), ("stderr", p.stderr)):
            with open(os.path.join(self.dir, f"{name}-{self.n}.log"), "w") as f:
                f.write(text)
        return p

    def ask(self, *texts, args=(), timeout=60, **envargs):
        argv = []
        for t in texts:
            argv += ["--ask", t]
        argv += ["--ask-timeout", str(timeout)] + list(args)
        p = self.run(argv, self.env(**envargs), timeout=timeout + 30)
        events = []
        for line in p.stdout.splitlines():
            line = line.strip()
            if line.startswith("{"):
                events.append(json.loads(line))
        r = Result(p, events)
        check(r.done is not None, f"no 'done' line (exit {p.returncode}):\n{p.stdout[-1500:]}\n{p.stderr[-1500:]}")
        return r

    def dump(self, topic, **envargs):
        p = self.run(["--dump", topic], self.env(**envargs))
        check(p.returncode == 0, f"--dump {topic} failed: {p.stderr[-800:]}")
        return json.loads(p.stdout)

    # What the stand-in saw.
    def chats(self):
        return self.mock.chat_requests()

    def advisors(self):
        return [r for r in self.chats() if r["advisor"]]

    def leads(self):
        return [r for r in self.chats() if not r["advisor"] and not r["images"]]


class TeamRun(Run):
    """A run with [team] mode=team: the others contribute before the answer."""

    def __init__(self, *args, **kw):
        super().__init__(*args, **kw)
        self.conf("[team]\nmode=team\n")


TESTS = []


def test(fn):
    TESTS.append(fn)
    return fn


def names(models):
    return sorted(short(m) for m in models)


# ----------------------------------------------------------------------------- answering fast
@test
def quick_model_answers_alone(suite):
    """As installed: one request, to one model, told not to think at length first; nobody is waited for."""
    r = Run(suite, "fast")
    try:
        d = r.ask(CHAT_Q).done
        chats = r.chats()
        check(d["error"] == "" and d["model"] == MISTRAL and d["reply"].startswith("LEAD "), f"{d}")
        check(len(chats) == 1 and not chats[0]["advisor"], f"{[(c['model'], c['advisor']) for c in chats]}")
        check("run_shell_command" in chats[0]["tools"], "it cannot act")
        check((chats[0]["template_args"] or {}).get("enable_thinking") is False, f"{chats[0]['template_args']}")
        check(d["t"] < 1.5, f"took {d['t']} s")
        check(r.dump("config")["team"]["mode"] == "fast", "fast is not the default")
    finally:
        r.close()


@test
def stuck_model_is_overtaken(suite):
    """The preferred model shows nothing: the next is asked too, its answer is used, and it goes first from then on."""
    b = Behaviour()
    b.delays = {MISTRAL: 25}
    r = Run(suite, "stuck", b)
    try:
        res = r.ask(CHAT_Q, "And of Italy?")
        first, second = res.turns
        check(first["error"] == "" and first["model"] == ULTRA and 1.5 < first["t"] < 4, f"{first['model']} after {first['t']} s")
        check(res.state(MISTRAL, first) == "late", f"{first['team']}")
        check(second["model"] == ULTRA and second["t"] - first["t"] < 1.5, f"the next message: {second['model']}, {second['t'] - first['t']} s")
        # Kept for the next start of the app.
        d = r.ask(CHAT_Q).done
        check(d["model"] == ULTRA and d["t"] < 1.5, f"after a restart: {d['model']}, {d['t']} s")
    finally:
        r.close()


@test
def two_stuck_models(suite):
    """Two in a row are stuck: still an answer within seconds."""
    b = Behaviour()
    b.delays = {ULTRA: 25, KIMI: 25}
    r = Run(suite, "stuck_two", b)
    try:
        res = r.ask(TOOL_Q)
        d = res.done
        check(d["error"] == "" and d["model"] == MINIMAX and "team-ok" in d["reply"], f"{d['model']} {d['error']}")
        check(d["t"] < 7, f"took {d['t']} s")
        # The second step of the turn went straight to the one that answered.
        check([l["model"] for l in r.leads() if l["roles"][-1] == "tool"] == [MINIMAX], "the next step was a race again")
    finally:
        r.close()


@test
def failing_model_costs_no_time(suite):
    """An error is not waited out: the next model is asked at once, and the failing one rests."""
    b = Behaviour()
    b.errors = {MISTRAL: (500, {"status": 500, "title": "Internal Server Error"})}
    r = Run(suite, "failing", b)
    try:
        d = r.ask(CHAT_Q).done
        check(d["error"] == "" and d["model"] == ULTRA and d["t"] < 1.5, f"{d['model']} {d['error']} {d['t']} s")
        r.mock.clear()
        d = r.ask(CHAT_Q).done
        check([c["model"] for c in r.chats()] == [ULTRA], f"next start: {[c['model'] for c in r.chats()]}")
    finally:
        r.close()


@test
def long_thinker_is_overtaken(suite):
    """A model that only streams its thinking is not an answer yet."""
    b = Behaviour()
    b.reasoning = {MISTRAL}
    b.word_delays = {MISTRAL: 6}
    r = Run(suite, "thinker", b)
    try:
        d = r.ask(CHAT_Q).done
        check(d["error"] == "" and d["model"] == ULTRA and d["t"] < 4.5, f"{d['model']} {d['error']} {d['t']} s")
    finally:
        r.close()


@test
def slow_writer_is_not_interrupted(suite):
    """Once a model writes, it is let finish: nobody else is asked."""
    b = Behaviour()
    b.word_delays = {MISTRAL: 0.5}
    r = Run(suite, "writer", b)
    try:
        d = r.ask(CHAT_Q).done
        check(d["error"] == "" and d["model"] == MISTRAL and d["t"] > 3, f"{d['model']} {d['error']} {d['t']} s")
        check(len(r.chats()) == 1, f"{[c['model'] for c in r.chats()]}")
    finally:
        r.close()


@test
def racing_models_act_once(suite):
    """Two models are asked for the same action: it runs once, for the one whose answer was used."""
    b = Behaviour()
    b.delays = {ULTRA: 2.6, KIMI: 0.4}  # both answer within a moment of each other
    r = Run(suite, "race_action", b)
    try:
        marker = os.path.join(r.dir, "ran.txt")
        b.tool_call = ("run_shell_command", {"command": "sh", "args": ["-c", f"echo ran >> {marker}; echo team-ok"]})
        d = r.ask(TOOL_Q).done
        check(d["error"] == "" and "team-ok" in d["reply"], f"{d}")
        time.sleep(0.5)
        with open(marker) as f:
            runs = f.read().count("ran")
        check(runs == 1 and len(d["tools"]) == 1, f"the command ran {runs} times")
        check(len({l["model"] for l in r.leads()}) == 2, f"asked: {[l['model'] for l in r.leads()]}")
    finally:
        r.close()


@test
def nobody_answers(suite):
    """Every model is stuck: the user is told within a minute, not left waiting."""
    b = Behaviour()
    b.default_delay = 200
    r = Run(suite, "nobody", b)
    try:
        res = r.ask(CHAT_Q, timeout=80)
        d = res.done
        check(res.rc == 1 and "not answering" in d["error"] and 40 < d["t"] < 60, f"{d['error']!r} after {d['t']} s")
    finally:
        r.close()


@test
def model_without_that_switch(suite):
    """A model that rejects "do not think" is asked again without it, and answers."""
    b = Behaviour()
    b.no_template_args = {MISTRAL}
    r = Run(suite, "no_switch", b)
    try:
        res = r.ask(CHAT_Q, "And of Italy?")
        check(all(t["error"] == "" and t["model"] == MISTRAL for t in res.turns), f"{[(t['model'], t['error']) for t in res.turns]}")
        check([c["status"] for c in r.chats()] == [400, 200, 200], f"{[c['status'] for c in r.chats()]}")
    finally:
        r.close()


@test
def long_chat_is_not_sent_whole(suite):
    """A long conversation: the new message arrives whole, the oldest parts stay behind."""
    r = Run(suite, "long_chat")
    try:
        big = [f"Note {n}: " + (f"word{n} " * 6000) for n in range(6)]  # about 40 KB each
        res = r.ask(*big, CHAT_Q, timeout=90)
        check(len(res.turns) == 7 and all(t["error"] == "" for t in res.turns), f"{[t['error'] for t in res.turns]}")
        sizes = [c["bytes"] for c in r.chats()]
        tools = r.chats()[0]["bytes"] - len(big[0])
        check(sizes[-1] < tools + 60000, f"request sizes: {sizes}")
        check(r.chats()[-1]["last_user"] == CHAT_Q, f"{r.chats()[-1]['last_user'][:80]!r}")
        check(r.chats()[5]["last_user_chars"] == len(big[5].strip()), "a new message was shortened")
        check(all(c["roles"][0] == "system" and c["roles"][1] == "user" and c["roles"][-1] == "user" for c in r.chats()),
              f"{[c['roles'] for c in r.chats()][-1]}")
    finally:
        r.close()


# ----------------------------------------------------------------------------- remembering
NOTES = "--- Earlier in this conversation ---"
OTHER_CHATS = "--- Earlier chats ---"


def said(text):
    return {"kind": "user", "content": text}


def replied(text):
    return {"kind": "assistant", "content": text}


def acted(n, command, output):
    """A step of a turn: a command and its output."""
    call = {"id": f"call-{n}", "name": "run_shell_command", "argumentsJson": json.dumps({"command": command}),
            "summary": "Run a command", "preview": command, "status": "done", "result": output}
    return [{"kind": "assistant", "content": "", "toolCalls": [call]},
            {"kind": "tool", "content": output, "toolCallId": call["id"], "toolName": "run_shell_command"}]


def busy_chat(turns, steps):
    """What a few days of real work leave behind: short messages, and a lot of output between them."""
    messages, n = [], 0
    for t in range(turns):
        messages.append(said(f"Request number {t}: please build part-{t}"))
        for s in range(steps):
            n += 1
            messages += acted(n, f"make part-{t} step-{s}", f"output {n} " * 400)
        messages.append(replied(f"Part-{t} is ready in /srv/part-{t}"))
    return messages


def alternates(request):
    roles = [r for r in request["roles"][1:] if r != "tool"]
    return roles[0] == "user" and all(not (a == b == "user") for a, b in zip(roles, roles[1:]))


@test
def long_chat_remembers_every_request(suite):
    """A chat full of tool output: what was asked, done and answered in it reaches the model, and it stays small."""
    r = Run(suite, "remembers")
    try:
        messages = busy_chat(turns=14, steps=30)
        # What a Claude model thought in an old chat is of no use to these models.
        messages[-1]["thinkingJson"] = json.dumps([{"type": "thinking", "thinking": "hm " * 40000, "signature": "x"}])
        r.save_chat("work", messages)
        r.ask(CHAT_Q, args=["--ask-chat", "latest"])
        c = r.chats()[0]
        spoken = c["system"] + "\n".join(t for _, t in c["texts"])
        lost = [t for t in range(14) if f"please build part-{t}" not in spoken or f"ready in /srv/part-{t}" not in spoken]
        check(not lost, f"requests the model knows nothing of: {lost}")
        real = [t for role, t in c["texts"] if role == "user"]
        check(len(real) >= 8, f"only {len(real)} of the user's messages were sent as they are")
        check("make part-13 step-28" in c["system"] or any("output" in t for role, t in c["texts"] if role == "tool"),
              "nothing of the last steps")
        check(c["last_user"] == CHAT_Q and alternates(c), f"{c['roles']}")
        check(c["bytes"] < 80000, f"{c['bytes']} bytes")
    finally:
        r.close()


@test
def very_long_chat_keeps_its_beginning(suite):
    """Hundreds of long messages: the latest are sent, the older ones noted, and how it began is never lost."""
    r = Run(suite, "beginning")
    try:
        messages = [said("My project is called Falcon-77, remember it"), replied("Noted.")]
        for t in range(200):
            messages += [said(f"Question {t} " + "about the details " * 60), replied(f"Answer {t} " + "with the details " * 80)]
        r.save_chat("talk", messages)
        r.ask(CHAT_Q, args=["--ask-chat", "talk"])
        c = r.chats()[0]
        everything = c["system"] + "".join(t for _, t in c["texts"])
        lost = [t for t in range(150, 200) if f"Question {t} " not in everything]
        check(not lost, f"of the last 50 requests these are lost: {lost}")
        check(NOTES in c["system"] and "Falcon-77" in c["system"], "the beginning is lost")
        check("more requests are not listed" in c["system"], "it does not say that something is missing")
        check(any(t.startswith("Question 199 ") for _, t in c["texts"]), "the latest exchange is lost")
        check(c["bytes"] < 80000 and alternates(c), f"{c['bytes']} bytes, {c['roles']}")
    finally:
        r.close()


@test
def short_chat_is_sent_as_it_is(suite):
    """Nothing is noted, shortened or left out while all of it fits; a request without an answer does not break the order."""
    r = Run(suite, "short_chat")
    try:
        r.save_chat("talk", [said("One"), replied("First"), said("Two"), {"kind": "error", "content": "failed"},
                             said("Three"), *acted(1, "echo three", "three"), replied("Third"),
                             said("Four"), replied("")])
        r.ask(CHAT_Q, args=["--ask-chat", "talk"])
        c = r.chats()[0]
        check(NOTES not in c["system"], "notes on a chat that fits")
        check([t for role, t in c["texts"] if role == "user"] == ["One", "Two\n\nThree", f"Four\n\n{CHAT_Q}"], f"{c['texts'][1:]}")
        check(("tool", "three") in [tuple(t) for t in c["texts"]] and alternates(c), f"{c['texts'][1:]}")
    finally:
        r.close()


@test
def new_chat_knows_the_others(suite):
    """A new chat is told what the latest ones were about; a deleted one is forgotten; switched off, nothing is told."""
    r = Run(suite, "other_chats")
    try:
        r.ask("My parrot is called Zorro")
        r.ask(CHAT_Q)
        first, second = r.chats()
        check(OTHER_CHATS not in first["system"], "notes on chats that do not exist")
        check(OTHER_CHATS in second["system"] and "Zorro" in second["system"], "the new chat does not know the old one")
        check("recall_chats" in second["tools"], f"{second['tools']}")
        check(CHAT_Q not in second["system"], "the current chat is listed as another one")
        r.mock.clear()
        r.conf("[behaviour]\nmemory=false\n")
        r.ask(CHAT_Q)
        c = r.chats()[0]
        check(OTHER_CHATS not in c["system"] and "recall_chats" not in c["tools"], "switched off, it still remembers")
        r.conf("")
        r.mock.clear()
        for f in os.listdir(r.chats_dir):
            if f.endswith(".json"):
                os.remove(os.path.join(r.chats_dir, f))
        r.ask(CHAT_Q)
        check("Zorro" not in r.chats()[0]["system"], "a deleted chat is remembered")
    finally:
        r.close()


@test
def old_chats_are_searched(suite):
    """recall_chats finds what was said long ago, in other chats and in this one, and never quotes tool output."""
    b = Behaviour()
    b.tool_call = ("recall_chats", {"query": "what was the parrot's name, parrots, tota ka naam"})
    r = Run(suite, "recall", b)
    try:
        r.save_chat("pets", [said("Hello"), replied("Hi"), said("Mera tota hai, uska naam Zorro hai (my parrot)"),
                             replied("What a nice name for a parrot!"), *acted(1, "echo parrot", "SECRET parrot output")], days_ago=90)
        for n in range(10):
            r.save_chat(f"other-{n}", [said(f"Chat {n} about the weather"), replied("It is sunny")], days_ago=n + 1)
        d = r.ask(TOOL_Q).done
        check([t["name"] for t in d["tools"]] == ["recall_chats"] and d["tools"][0]["status"] == "done", f"{d['tools']}")
        ask, found = r.chats()
        check("Zorro" not in ask["system"], "the test proves nothing: the chat is among the latest")
        check("Zorro" in found["tool_result"] and "nice name" in found["tool_result"], f"{found['tool_result'][:600]}")
        check("SECRET" not in found["tool_result"] and "weather" not in found["tool_result"], f"{found['tool_result'][:600]}")
        check(TOOL_Q not in found["tool_result"], "it found the question itself")
        # What the message itself names is looked up without being asked for.
        for text, there in (("Do you remember the name of my parrot?", True), ("mere tote (parrot) ka naam kya tha, yaad hai?", True),
                            ("What is the capital of France?", False), ("Which parrot food is cheap in Lahore or Karachi today?", False)):
            r.mock.clear()
            r.ask(text)
            system = r.chats()[0]["system"]
            check(("Zorro" in system) == there, f"{text!r}: found {'Zorro' in system}")
            check("SECRET" not in system, "tool output is quoted")
        for query, wanted in (("", "Chat 0 about the weather"), ("submarine", "Nothing in the earlier chats"), ("PARROTS", "Zorro")):
            r.mock.clear()
            b.tool_call = ("recall_chats", {"query": query})
            r.ask(TOOL_Q)
            check(wanted in r.chats()[-1]["tool_result"], f"{query!r}: {r.chats()[-1]['tool_result'][:400]}")
    finally:
        r.close()


@test
def saved_chat_survives_a_full_disk(suite):
    """A chat that cannot be written is left as it was, not emptied."""
    r = Run(suite, "full_disk")
    try:
        r.save_chat("talk", [said("One"), replied("First")])
        path = os.path.join(r.chats_dir, "talk.json")
        before = open(path).read()
        argv = ["bash", "-c", 'ulimit -f 0; exec "$@"', "ask", suite.bin, "--ask", CHAT_Q, "--ask-chat", "talk", "--ask-timeout", "20"]
        subprocess.run(argv, env=r.env(), capture_output=True, text=True, timeout=60, preexec_fn=lambda: signal.signal(signal.SIGXFSZ, signal.SIG_IGN))
        check(open(path).read() == before, "the saved chat was damaged")
        r.ask(CHAT_Q, args=["--ask-chat", "talk"])
        check(len(json.load(open(path))["messages"]) == 4 and (os.stat(path).st_mode & 0o777) == 0o600, "it was not saved afterwards")
    finally:
        r.close()


@test
def speed_test_shows_who_is_quick(suite):
    """--speed-test: a line per model, and what it found decides who is asked first."""
    b = Behaviour()
    b.delays = {MISTRAL: 4}
    b.errors = {ULTRA: (404, {"status": 404, "title": "Not Found"})}
    r = Run(suite, "speed", b)
    try:
        p = r.run(["--speed-test", ",".join([MISTRAL, ULTRA, GLM])])
        lines = [json.loads(x) for x in p.stdout.splitlines() if x.startswith("{")]
        models = {x["id"]: x for x in lines if x["event"] == "model"}
        check(p.returncode == 0 and set(models) == {MISTRAL, ULTRA, GLM}, f"{p.returncode} {p.stdout[-600:]} {p.stderr[-300:]}")
        check(models[GLM]["ok"] and models[GLM]["firstWordMs"] < 1500 and models[MISTRAL]["firstWordMs"] >= 4000, f"{models}")
        check(models[ULTRA]["code"] == "not_found", f"{models[ULTRA]}")
        check("nvapi-test" not in p.stdout + p.stderr, "the key was printed")
        r.mock.clear()
        d = r.ask(CHAT_Q).done
        check(d["model"] == GLM and [c["model"] for c in r.chats()] == [GLM], f"{d['model']} {[c['model'] for c in r.chats()]}")
    finally:
        r.close()


@test
def built_in_lists(suite):
    """Without a [team] section the built-in groups are used: every kind has a team with several publishers' models."""
    r = Run(suite, "built_in", service=False)
    try:
        os.remove(r.conf_path)
        t = r.dump("team", extra={"SHADOW_ASSISTANT_NO_MODEL_REFRESH": "1"})
        groups = {g["kind"]: [m["id"] for m in g["members"]] for g in t["groups"]}
        check(set(groups) >= {"coding", "agents", "chat", "vision"}, f"{list(groups)}")
        for kind, ids in groups.items():
            check(len(ids) >= 4 and len(set(ids)) == len(ids) and len({i.split("/")[0] for i in ids}) >= 2, f"{kind}: {ids}")
    finally:
        r.close()


# ----------------------------------------------------------------------------- the team at work
@test
def chat_team_works_in_parallel(suite):
    """A question goes to every chat model at once; the lead answers with all their notes."""
    b = Behaviour()
    b.default_delay = 0.6
    r = TeamRun(suite, "chat_team", b)
    try:
        res = r.ask(CHAT_Q)
        d = res.done
        check(res.rc == 0 and d["error"] == "", f"failed: {d}")
        check(d["provider"] == "nvidia" and d["kind"] == "chat" and d["model"] == MISTRAL, f"{d['provider']} {d['kind']} {d['model']}")
        adv, leads = r.advisors(), r.leads()
        check(names(a["model"] for a in adv) == names(CHAT[1:]), f"advisors asked: {names(a['model'] for a in adv)}")
        check(len(leads) == 1 and leads[0]["model"] == MISTRAL, f"lead requests: {[l['model'] for l in leads]}")
        # At the same time: every advisor was asked before the first one had answered.
        check(max(a["start"] for a in adv) < min(a["end"] for a in adv),
              f"advisors were not asked at the same time: {[(round(a['start'] % 100, 2), round(a['end'] % 100, 2)) for a in adv]}")
        # The lead waited for them, and got every note.
        check(leads[0]["start"] >= max(a["end"] for a in adv) - 0.05, "the lead started before the advisors were done")
        check(sorted(leads[0]["notes"]) == names(CHAT[1:]), f"notes in the lead's prompt: {leads[0]['notes']}")
        # Seven models at 0.6 s each, one after the other, would be 4.2 s before the lead even starts.
        check(d["t"] < 3.0, f"took {d['t']} s: not parallel")
        # Only the lead can act.
        check(all(a["tools"] == [] for a in adv), "an advisor was given tools")
        check("run_shell_command" in leads[0]["tools"], f"the lead has no tools: {leads[0]['tools']}")
        check(d["reply"].startswith("LEAD mistral-large-4-1t-a52b | notes: "), f"reply: {d['reply']!r}")
        check(all(m["state"] == "done" for m in d["team"]) and len(d["team"]) == 8, f"team: {d['team']}")
        check(all(c["authorised"] for c in r.chats()), "a request went out without the key")
        # The progress lines show the team gathering, then the lead working.
        team_events = [e for e in res.events if e["event"] == "team"]
        check(any(e["gathering"] for e in team_events), "no progress line while the team worked")
        check(any(not e["gathering"] and e["members"][0]["state"] == "working" for e in team_events),
              "no progress line for the lead answering")
    finally:
        r.close()


@test
def coding_team(suite):
    """A programming request goes to the coding models; kimi leads."""
    r = TeamRun(suite, "coding")
    try:
        d = r.ask(CODE_Q).done
        check(d["kind"] == "coding" and d["model"] == KIMI, f"{d['kind']} {d['model']}")
        check(names(a["model"] for a in r.advisors()) == names(CODING[1:]), f"{names(a['model'] for a in r.advisors())}")
        check(sorted(r.leads()[0]["notes"]) == names(CODING[1:]), f"{r.leads()[0]['notes']}")
        # The mock's note says which brief the advisor got.
        check(d["error"] == "" and "notes: " in d["reply"], f"{d}")
        # Code gets more room than talk.
        check(all(a["max_tokens"] >= 2000 for a in r.advisors()), f"{[a['max_tokens'] for a in r.advisors()]}")
    finally:
        r.close()


@test
def action_runs_once(suite):
    """Eight models plan, one command runs: only the lead acts, and only once."""
    b = Behaviour()
    marker = None
    r = TeamRun(suite, "action", b)
    try:
        marker = os.path.join(r.dir, "ran.txt")
        b.tool_call = ("run_shell_command", {"command": "sh", "args": ["-c", f"echo ran >> {marker}; echo team-ok"]})
        res = r.ask(TOOL_Q)
        d = res.done
        check(d["kind"] == "agents" and d["model"] == ULTRA, f"{d['kind']} {d['model']}")
        check([t["name"] for t in d["tools"]] == ["run_shell_command"] and d["tools"][0]["status"] == "done", f"{d['tools']}")
        with open(marker) as f:
            runs = f.read().count("ran")
        check(runs == 1, f"the command ran {runs} times")
        check("team-ok" in d["reply"] and d["reply"].startswith("LEAD nemotron-3-ultra-550b-a55b"), f"{d['reply']!r}")
        adv, leads = r.advisors(), r.leads()
        # The advisors work once per message, not once per round.
        check(len(adv) == len(AGENTS) - 1, f"{len(adv)} advisor requests")
        check(len(leads) == 2 and all(l["model"] == ULTRA for l in leads), f"{[l['model'] for l in leads]}")
        check(sorted(leads[0]["notes"]) == sorted(leads[1]["notes"]) == names(m for m in AGENTS if m != ULTRA),
              f"notes: {leads[0]['notes']} / {leads[1]['notes']}")
        check(leads[1]["roles"][-2:] == ["assistant", "tool"], f"second round: {leads[1]['roles']}")
    finally:
        r.close()


@test
def command_line_and_arguments(suite):
    """Whichever way a model fills in "command" and "args", the same program runs with the same arguments."""
    for command, args in (("echo", ["team-ok", "2"]), ("echo team-ok 2", []), ("echo team-ok 2", ["team-ok", "2"]),
                          ("echo team-ok", ["2"])):
        b = Behaviour()
        b.tool_call = ("run_shell_command", {"command": command, "args": args})
        r = Run(suite, "argv", b)
        try:
            d = r.ask(TOOL_Q).done
            check(d["tools"][0]["preview"] == "echo team-ok 2" and d["tools"][0]["status"] == "done", f"{command!r} {args}: {d['tools']}")
        finally:
            r.close()


@test
def asks_before_acting(suite):
    """With "ask every time" the team's plan waits for a yes; a no runs nothing."""
    for answer, expect in (("", "pending"), ("yes", "done"), ("no", "denied")):
        b = Behaviour()
        r = Run(suite, "asks_" + (answer or "wait"), b)
        try:
            marker = os.path.join(r.dir, "ran.txt")
            b.tool_call = ("run_shell_command", {"command": "sh", "args": ["-c", f"echo ran >> {marker}"]})
            r.conf("[behaviour]\nautonomy=ask_every\n")
            res = r.ask(TOOL_Q, args=["--ask-approve", answer] if answer else [])
            d = res.done
            check(d["tools"] and d["tools"][0]["status"] == expect, f"answer {answer!r}: {d['tools']}")
            check(os.path.exists(marker) == (answer == "yes"), f"answer {answer!r}: ran = {os.path.exists(marker)}")
            check(d["awaiting"] == (answer == ""), f"answer {answer!r}: awaiting = {d['awaiting']}")
            check(any(e["event"] == "confirm" for e in res.events), "no question was asked")
        finally:
            r.close()


@test
def think_hard_brings_everyone(suite):
    """High thinking: also in fast mode others contribute, from every group, and the lead thinks."""
    r = Run(suite, "think_hard")
    try:
        d = r.ask(CHAT_Q, args=["--ask-think-hard"]).done
        everyone = set(CHAT) | set(CODING) | set(AGENTS)
        asked = {a["model"] for a in r.advisors()}
        check(len(asked) == 8 and asked <= everyone - {MISTRAL}, f"{names(asked)}")
        check(asked & (set(CODING) - set(CHAT)), f"only the chat group was asked: {names(asked)}")
        check(d["model"] == MISTRAL and len(r.leads()[0]["notes"]) == 8, f"{d['model']} {r.leads()[0]['notes']}")
        check((r.leads()[0]["template_args"] or {}).get("enable_thinking") is True, f"{r.leads()[0]['template_args']}")
        check(all((a["template_args"] or {}).get("enable_thinking") is False for a in r.advisors()),
              "an advisor was not told to be quick")
    finally:
        r.close()


# ----------------------------------------------------------------------------- how much she thinks
OMNI = "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning"
INKLING = "thinkingmachines/inkling-2-mini"


@test
def every_family_has_its_own_words(suite):
    """No, low, medium and high thinking, in the words each family of models knows."""
    on, off = {"enable_thinking": True, "thinking": True}, {"enable_thinking": False, "thinking": False}
    want = {
        MISTRAL: [off, on, on, on],
        SUPER_VL: [off, dict(on, low_effort=True), on, on],
        ULTRA: [off, dict(on, medium_effort=True), dict(on, medium_effort=True), on],
        LIGHTNING: [off] + [dict(on, reasoning_budget=n) for n in (1024, 4096, 8192)],
        OMNI: [off] + [dict(on, reasoning_budget=n) for n in (1024, 4096, 8192)],
        GLM: [dict(off, reasoning_effort="low")] + [dict(on, reasoning_effort=n) for n in ("low", "medium", "high")],
        INKLING: [dict(off, reasoning_effort="none")] + [dict(on, reasoning_effort=n) for n in ("low", "medium", "high")],
        MINIMAX: [dict(off, thinking_mode="disabled")] + [dict(on, reasoning_effort=n) for n in ("low", "medium", "high")],
    }
    b = Behaviour()
    b.models.append(INKLING)
    r = Run(suite, "families", b)
    try:
        for model, bodies in want.items():
            r.conf(f"[team]\nmode=solo\nlead_chat={model}\nchat={model}\n")
            for level, body in zip(("off", "low", "medium", "high"), bodies):
                r.mock.clear()
                d = r.ask(CHAT_Q, args=["--ask-thinking", level]).done
                sent = [(c["model"], c["template_args"]) for c in r.chats()]
                check(d["error"] == "" and sent == [(model, body)], f"{model} {level}: {sent}, wanted {body}")
    finally:
        r.close()


@test
def chosen_level_is_kept(suite):
    """[behaviour] thinking= counts from the first message; --ask-thinking is for one run; nonsense counts as unset."""
    r = Run(suite, "level")
    try:
        check(r.dump("config")["thinking"] == "off", "as installed")
        for value, effect, thinks in (("low", "low", True), (" Medium ", "medium", True), ("lots", "off", False)):
            r.conf(f"[behaviour]\nthinking={value}\n")
            r.mock.clear()
            d = r.ask(CHAT_Q).done
            check(r.dump("config")["thinking"] == effect, f"{value!r}: {r.dump('config')['thinking']}")
            check(d["error"] == "" and len(r.chats()) == 1, f"{value!r}: {len(r.chats())} requests, {d['error']}")
            check(r.chats()[0]["template_args"]["enable_thinking"] is thinks, f"{value!r}: {r.chats()[0]['template_args']}")
        r.conf("[behaviour]\nthinking=medium\n")
        r.mock.clear()
        r.ask(CHAT_Q, args=["--ask-thinking", "off"])
        check(r.chats()[0]["template_args"]["enable_thinking"] is False, "--ask-thinking off was ignored")
        check(r.dump("config")["thinking"] == "medium", "--ask-thinking changed the setting")
        p = r.run(["--ask", CHAT_Q, "--ask-thinking", "some"])
        check(p.returncode == 2 and "off, low, medium or high" in p.stderr, f"{p.returncode} {p.stderr[-200:]}")
    finally:
        r.close()


@test
def thinking_model_is_given_time(suite):
    """Asked to think, a model that does is not overtaken, and it does not count as a slow one afterwards."""
    b = Behaviour()
    b.think_time = {MISTRAL: 7}
    r = Run(suite, "given_time", b)
    try:
        r.conf("[behaviour]\nthinking=low\n")
        d = r.ask(CHAT_Q).done
        check(d["error"] == "" and d["model"] == MISTRAL and d["t"] > 6.5, f"{d['model']} {d['error']} {d['t']} s")
        check([c["model"] for c in r.chats()] == [MISTRAL], f"others were asked: {[c['model'] for c in r.chats()]}")
        b.think_time = {}
        r.mock.clear()
        r.conf("")
        d = r.ask(CHAT_Q).done
        check([c["model"] for c in r.chats()] == [MISTRAL], f"without thinking: {[c['model'] for c in r.chats()]}")
    finally:
        r.close()


@test
def silent_model_is_overtaken_when_thinking(suite):
    """Asked to think, a model that shows nothing at all is still not waited for."""
    b = Behaviour()
    b.delays = {MISTRAL: 25}
    r = Run(suite, "silent_thinker", b)
    try:
        d = r.ask(CHAT_Q, args=["--ask-thinking", "medium"]).done
        check(d["error"] == "" and d["model"] == ULTRA and 3.5 < d["t"] < 7, f"{d['model']} {d['error']} {d['t']} s")
    finally:
        r.close()


@test
def model_that_rejects_a_level(suite):
    """A model that rejects being told how much to think answers all the same."""
    b = Behaviour()
    b.no_template_args = {MISTRAL}
    r = Run(suite, "no_level", b)
    try:
        res = r.ask(CHAT_Q, "And of Italy?", args=["--ask-thinking", "low"])
        check(all(t["error"] == "" and t["model"] == MISTRAL for t in res.turns), f"{[(t['model'], t['error']) for t in res.turns]}")
        check([c["status"] for c in r.chats()] == [400, 200, 200], f"{[c['status'] for c in r.chats()]}")
    finally:
        r.close()


# ----------------------------------------------------------------------------- save mode
SAVE = "[behaviour]\nsave_mode=true\n"


@test
def save_mode_asks_one_model(suite):
    """Save mode: one request for one answer — in team mode, with high thinking — and the team setting stays."""
    r = Run(suite, "save")
    try:
        r.ask(CHAT_Q)
        usual = r.chats()[0]
        for conf, args in ((SAVE, []), (SAVE + "[team]\nmode=team\n", []), (SAVE, ["--ask-thinking", "high"])):
            r.conf(conf)
            r.mock.clear()
            d = r.ask(CODE_Q, args=args).done
            check(d["error"] == "" and len(r.chats()) == 1 and not r.advisors(),
                  f"{conf!r} {args}: {[(c['model'], c['advisor']) for c in r.chats()]} {d['error']}")
            check(r.chats()[0]["max_tokens"] == (8192 if args else 4096), f"{args}: {r.chats()[0]['max_tokens']}")
        r.conf(SAVE + "[team]\nmode=team\n")
        c = r.dump("config")
        check(c["saveMode"] is True and c["team"]["mode"] == "team", f"{c['saveMode']} {c['team']['mode']}")
        check("costs the user money" in r.chats()[0]["system"] and "costs the user money" not in usual["system"],
              "it is not told to be brief, or always is")
        check(usual["max_tokens"] == 8192, f"without it: {usual['max_tokens']}")
    finally:
        r.close()


@test
def save_mode_never_asks_two_at_a_time(suite):
    """Save mode: a slow model is not raced; one that shows nothing for long is ended before the next is asked."""
    b = Behaviour()
    b.delays = {MISTRAL: 6}
    r = Run(suite, "save_slow", b)
    try:
        r.conf(SAVE)
        d = r.ask(CHAT_Q).done
        check(d["error"] == "" and [c["model"] for c in r.chats()] == [MISTRAL], f"{[c['model'] for c in r.chats()]} {d['error']}")
        b.delays = {}
        b.errors = {ULTRA: (500, {"status": 500, "title": "Internal Server Error"}),
                    KIMI: (500, {"status": 500, "title": "Internal Server Error"})}
        r.mock.clear()
        d = r.ask(TOOL_Q).done
        models = [c["model"] for c in r.chats()]
        check(d["error"] == "" and "team-ok" in d["reply"], f"{d['error']} {d['reply']!r}")
        check(len(models) == len(set(models)) + 1, f"asked: {models}")  # the one that answered took both steps
        chats = sorted(r.chats(), key=lambda c: c["start"])
        check(all(a["end"] <= n["start"] + 0.05 for a, n in zip(chats, chats[1:])), "two were asked at the same time")
    finally:
        r.close()


@test
def save_mode_leaves_a_stuck_model(suite):
    """Save mode: a model that sends nothing at all does not keep the user waiting for ever."""
    b = Behaviour()
    b.delays = {MISTRAL: 60}
    r = Run(suite, "save_stuck", b)
    try:
        r.conf(SAVE)
        d = r.ask(CHAT_Q).done
        check(d["error"] == "" and d["model"] != MISTRAL and 19 < d["t"] < 24, f"{d['model']} {d['error']} {d['t']} s")
    finally:
        r.close()


@test
def save_mode_sends_less(suite):
    """Save mode: the same long chat costs less than half, what was asked before is still known, and the new message is whole."""
    r = Run(suite, "save_less")
    try:
        r.save_chat("work", busy_chat(turns=14, steps=12))
        for n in range(8):
            r.save_chat(f"other-{n}", [said(f"The {n}th list: " + "milk eggs bread " * 40), replied("Noted. " * 60)], days_ago=n + 1)
        question = CHAT_Q + " " + "Take your time. " * 100
        sizes = {}
        for conf in ("", SAVE):
            r.conf(conf)
            r.mock.clear()
            shutil.copy(os.path.join(r.chats_dir, "work.json"), os.path.join(r.dir, "work.json"))
            d = r.ask(question, args=["--ask-chat", "work"]).done
            shutil.copy(os.path.join(r.dir, "work.json"), os.path.join(r.chats_dir, "work.json"))
            c = r.chats()[0]
            check(d["error"] == "" and c["last_user"].strip() == question.strip() and alternates(c), f"{conf!r}: {d['error']} {c['roles']}")
            sizes[conf] = c["system_chars"] + c["chars"]
        check(sizes[SAVE] < sizes[""] / 2, f"characters sent: {sizes}")
        spoken = c["system"] + "\n".join(t for _, t in c["texts"])
        check(all(f"please build part-{t}" in spoken for t in (0, 11, 12, 13)), "it knows too little of the chat")
    finally:
        r.close()


@test
def save_mode_measures_nothing(suite):
    """Save mode: the open window sends no small requests to every model in the background."""
    r = Run(suite, "save_quiet")

    def open_window(seconds):
        """The real window, on no screen, until it has asked somebody something."""
        window = subprocess.Popen([suite.bin], env=r.env(extra={"QT_QPA_PLATFORM": "offscreen", "QT_QUICK_BACKEND": "software"}),
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        began = time.time()
        try:
            while time.time() - began < seconds and not r.chats():
                check(window.poll() is None, f"the window closed: {window.returncode}")
                time.sleep(0.1)
        finally:
            window.terminate()
            window.wait(timeout=10)
        return time.time() - began

    try:
        took = open_window(25)
        check(r.chats(), "nothing is measured without save mode either: this test shows nothing")
        os.remove(r.cache_path)
        r.mock.clear()
        r.conf(SAVE)
        open_window(took + 3)
        check(not r.chats(), f"{len(r.chats())} requests, and nobody asked anything")
        check(any(q["path"].endswith("/models") for q in r.mock.requests), "the window had not even read the list of models")
    finally:
        r.close()


@test
def save_mode_looks_once(suite):
    """Save mode: one model looks at a picture; the next only when that one cannot."""
    b = Behaviour()
    b.tool_trigger = r"\blook at\b"
    r = Run(suite, "save_vision", b)
    try:
        r.conf(SAVE)
        picture = os.path.join(r.dir, "small.png")
        png(picture, 320, 200)
        b.tool_call = ("look_at_image", {"path": picture, "question": "What is in it?"})
        d = r.ask("Please look at the picture").done
        looks = [c["model"] for c in r.chats() if c["images"]]
        check(d["tools"][0]["status"] == "done" and len(looks) == 1, f"{names(looks)} {d['tools']}")
        r.mock.clear()
        b.errors = {looks[0]: (500, {"status": 500, "title": "Internal Server Error"})}
        d = r.ask("Please look at the picture").done
        again = [c["model"] for c in r.chats() if c["images"]]
        check(d["tools"][0]["status"] == "done" and 1 <= len(again) <= 2 and again[-1] != looks[0], f"{again} {d['tools']}")
        r.mock.clear()
        b.errors = {m: (500, {"status": 500, "title": "Internal Server Error"}) for m in VISION}
        d = r.ask("Please look at the picture", timeout=90).done
        check(d["tools"][0]["status"] in ("failed", "error"), f"nobody could look: {d['tools']}")
    finally:
        r.close()


@test
def solo_mode(suite):
    """[team] mode=solo: one model, one request."""
    r = Run(suite, "solo")
    try:
        r.conf("[team]\nmode=solo\n")
        d = r.ask(CHAT_Q).done
        chats = r.chats()
        check(len(chats) == 1 and chats[0]["model"] == MISTRAL and not chats[0]["advisor"], f"{[(c['model'], c['advisor']) for c in chats]}")
        check(chats[0]["notes"] == [] and d["reply"].startswith("LEAD mistral-large-4-1t-a52b | notes:  |"), f"{d['reply']!r}")
        check(len(d["team"]) == 1 and d["team"][0]["role"] == "lead", f"{d['team']}")
        check(r.dump("config")["team"]["mode"] == "solo", "config does not say solo")
    finally:
        r.close()


@test
def max_models_limits_the_team(suite):
    """[team] max_models=3: the lead and two others."""
    r = TeamRun(suite, "max_models")
    try:
        r.conf("[team]\nmode=team\nmax_models=3\n")
        d = r.ask(CHAT_Q).done
        check([a["model"] for a in sorted(r.advisors(), key=lambda a: CHAT.index(a["model"]))] == CHAT[1:3],
              f"{[a['model'] for a in r.advisors()]}")
        check(len(d["team"]) == 3, f"{d['team']}")
    finally:
        r.close()


@test
def custom_groups(suite):
    """The groups can be set in the conf file; unknown models are simply not asked."""
    r = TeamRun(suite, "custom")
    try:
        r.conf(f"[team]\nmode=team\nchat={GEMMA}, example/not-a-model, {LAGUNA}, {KIMI}\nlead_chat={LAGUNA}\n")
        d = r.ask(CHAT_Q).done
        check(d["model"] == LAGUNA, f"lead: {d['model']}")
        check(names(a["model"] for a in r.advisors()) == names([GEMMA, KIMI]), f"{names(a['model'] for a in r.advisors())}")
        check(not any(c["model"] == "example/not-a-model" for c in r.chats()), "a model the service does not list was asked")
    finally:
        r.close()


@test
def multi_turn_conversation(suite):
    """The second message: advisors get the conversation as alternating turns; the lead gets it all."""
    r = TeamRun(suite, "multi_turn")
    try:
        res = r.ask(CHAT_Q, "And of Italy?")
        check(len(res.turns) == 2 and all(t["error"] == "" for t in res.turns), f"{res.turns}")
        check("Italy" in res.turns[1]["reply"] and "France" in res.turns[0]["reply"], f"{[t['reply'] for t in res.turns]}")
        second = [c for c in r.chats() if c["last_user"] == "And of Italy?"]
        adv = [c for c in second if c["advisor"]]
        lead = [c for c in second if not c["advisor"]]
        check(len(adv) == 7 and len(lead) == 1, f"{len(adv)} advisors, {len(lead)} leads in turn 2")
        check(all(a["roles"] == ["system", "user", "assistant", "user"] for a in adv), f"{adv[0]['roles']}")
        check(lead[0]["roles"] == ["system", "user", "assistant", "user"], f"{lead[0]['roles']}")
        # Turn 2's notes are turn 2's: seven fresh ones.
        check(len(lead[0]["notes"]) == 7, f"{lead[0]['notes']}")
    finally:
        r.close()


@test
def classification(suite):
    """Which team a request goes to."""
    cases = [
        ("What is the capital of France?", "chat"), ("How do I make pancakes?", "chat"),
        ("What type of dog is calm?", "chat"), ("Tell me about Java, the island", "chat"),
        ("Is rust on a car dangerous?", "chat"), ("Tell me a joke", "chat"),
        ("Write a python function that reverses a string", "coding"), ("Explain this in Rust", "coding"),
        ("write me a program that sorts numbers", "coding"), ("How do I center a div in CSS?", "coding"),
        ("What does main.cpp do?", "coding"), ("I need a C++ example", "coding"),
        ("Open Firefox", "agents"), ("Shadow, open the terminal", "agents"), ("Can you install vlc?", "agents"),
        ("What's using my disk space?", "agents"), ("List files in my home folder", "agents"),
        ("Summarise my system info", "agents"), ("What is on my screen?", "agents"),
        ("How much RAM do I have?", "agents"), ("make a folder called work", "agents"),
    ]
    b = Behaviour()
    b.tool_trigger = r"\bnever matches\b"
    r = Run(suite, "classify", b)
    try:
        r.conf("[team]\nmode=solo\n[tools]\ndisabled=run_shell_command\n")
        res = r.ask(*[c[0] for c in cases], timeout=120)
        got = [t["kind"] for t in res.turns]
        wrong = [(text, want, have) for (text, want), have in zip(cases, got) if want != have]
        check(len(got) == len(cases) and not wrong, f"wrong team for: {wrong} ({len(got)} turns)")
        # A model of that kind's group answers: the preferred one, or one already known to be quick.
        group_of = {"chat": CHAT, "coding": CODING, "agents": AGENTS}
        check(all(t["model"] in group_of[k] for t, (_, k) in zip(res.turns, cases)), "the model does not follow the kind")
    finally:
        r.close()


# ----------------------------------------------------------------------------- when things go wrong
@test
def retired_models_are_left_out(suite):
    """Models NVIDIA no longer lists are neither asked nor chosen as lead."""
    b = Behaviour()
    b.models = [m for m in b.models if m not in (KIMI, MINIMAX, GEMMA)]
    r = TeamRun(suite, "retired", b)
    try:
        d = r.ask(CODE_Q).done
        check(d["error"] == "" and d["model"] == ULTRA, f"lead: {d['model']} {d['error']}")
        asked = {c["model"] for c in r.chats()}
        check(not asked & {KIMI, MINIMAX, GEMMA}, f"asked a retired model: {asked & {KIMI, MINIMAX, GEMMA}}")
        check(names(a["model"] for a in r.advisors()) == names([SUPER_VL, LAGUNA]), f"{names(a['model'] for a in r.advisors())}")
        team = r.dump("team")
        coding = next(g for g in team["groups"] if g["kind"] == "coding")
        avail = {m["id"]: m["available"] for m in coding["members"]}
        check(avail[KIMI] is False and avail[ULTRA] is True and coding["lead"] == short(ULTRA), f"{coding}")
    finally:
        r.close()


@test
def failing_advisors_do_not_matter(suite):
    """Advisors that fail (server error, not offered, no credit) are left out; the answer still comes."""
    b = Behaviour()
    b.errors = {BOLT: (500, {"status": 500, "title": "Internal Server Error"}),
                STEP: (404, {"status": 404, "title": "Not Found"}),
                GLM: (402, {"status": 402, "title": "Payment Required"})}
    r = TeamRun(suite, "adv_fail", b)
    try:
        res = r.ask(CHAT_Q)
        d = res.done
        check(res.rc == 0 and d["error"] == "", f"{d}")
        check(sorted(r.leads()[0]["notes"]) == names([SUPER_VL, MUSE, LAGUNA, ULTRA]), f"{r.leads()[0]['notes']}")
        check([res.state(m) for m in (BOLT, STEP, GLM)] == ["failed"] * 3 and res.state(MUSE) == "done", f"{d['team']}")
        # One try each: an advisor is not worth retrying.
        check(all(sum(1 for c in r.chats() if c["model"] == m) == 1 for m in (BOLT, STEP, GLM)), "a failed advisor was asked again")
    finally:
        r.close()


@test
def slow_advisor_is_left_out(suite):
    """Nobody waits for the slowest: soon after most of the others are done, a slow model is dropped."""
    b = Behaviour()
    b.delays = {MUSE: 12}
    r = TeamRun(suite, "adv_slow", b)
    try:
        r.conf("[team]\nmode=team\nadvisor_seconds=3\n")
        res = r.ask(CHAT_Q)
        d = res.done
        check(d["error"] == "" and 1.0 <= d["t"] < 3, f"took {d['t']} s: {d['error']}")
        check(res.state(MUSE) == "late", f"{d['team']}")
        check(short(MUSE) not in r.leads()[0]["notes"] and len(r.leads()[0]["notes"]) == 6, f"{r.leads()[0]['notes']}")
    finally:
        r.close()


@test
def all_advisors_fail(suite):
    """Even with nobody else answering, the lead answers alone."""
    b = Behaviour()
    b.errors = {m: (500, {"status": 500, "title": "Internal Server Error"}) for m in CHAT[1:]}
    r = TeamRun(suite, "adv_all_fail", b)
    try:
        d = r.ask(CHAT_Q).done
        check(d["error"] == "" and d["reply"].startswith("LEAD mistral-large-4-1t-a52b | notes:  |"), f"{d}")
    finally:
        r.close()


@test
def lead_that_cannot_use_tools(suite):
    """A lead that rejects tools hands over to the next one, and is remembered."""
    b = Behaviour()
    b.no_tools = {ULTRA}
    r = TeamRun(suite, "lead_no_tools", b)
    try:
        res = r.ask(TOOL_Q)
        d = res.done
        check(d["error"] == "" and d["model"] == KIMI and "team-ok" in d["reply"], f"{d['model']} {d['error']} {d['reply']!r}")
        leads = [l["model"] for l in r.leads()]
        check(leads == [ULTRA, KIMI, KIMI], f"lead requests: {leads}")
        # The notes went to the second lead as well, and the advisors were not asked again.
        check(len(r.leads()[1]["notes"]) >= 6 and len(r.advisors()) == len(AGENTS) - 1, f"{r.leads()[1]['notes']}")
        with open(r.cache_path) as f:
            cache = json.load(f)
        check(ULTRA in json.dumps(cache.get("noTools", cache)), f"not remembered: {cache.keys()}")
        # Next time it is not tried as lead at all.
        r.mock.clear()
        d2 = r.ask(TOOL_Q).done
        check(d2["model"] == KIMI and [l["model"] for l in r.leads()] == [KIMI, KIMI], f"{[l['model'] for l in r.leads()]}")
        check(ULTRA in {a["model"] for a in r.advisors()}, "a model without tools can still advise")
    finally:
        r.close()


@test
def not_found_is_not_no_tools(suite):
    """NVIDIA's 404 for a model the account lacks mentions "function": that says nothing about tools."""
    b = Behaviour()
    b.errors = {ULTRA: (404, {"status": 404, "title": "Not Found",
                              "detail": "Function 'nvidia/nemotron-3-ultra-550b-a55b': Not found for account 'x'"})}
    r = Run(suite, "notfound_function", b)
    try:
        d = r.ask(TOOL_Q).done
        check(d["error"] == "" and d["model"] == KIMI and "team-ok" in d["reply"], f"{d['model']} {d['error']}")
        cache = {}
        if os.path.exists(r.cache_path):
            with open(r.cache_path) as f:
                cache = json.load(f)
        check(not cache.get("noTools"), f"learnt from a 404: {cache.get('noTools')}")
    finally:
        r.close()


@test
def complaint_about_the_conversation_is_not_learnt(suite):
    """An error on a request that carries earlier tool results is not held against the model's tools."""
    b = Behaviour()
    b.tool_history_errors = {ULTRA: (400, {"error": {"message": "Unexpected role 'tool' after tool_calls in messages."}})}
    r = Run(suite, "tool_history", b)
    try:
        d = r.ask(TOOL_Q).done
        # The second round fails on the first lead; the next lead finishes the turn.
        check(d["error"] == "" and d["model"] == KIMI and "team-ok" in d["reply"], f"{d['model']} {d['error']} {d['reply']!r}")
        check(len(d["tools"]) == 1 and d["tools"][0]["status"] == "done", f"the command ran {len(d['tools'])} times")
        with open(r.cache_path) as f:
            cache = json.load(f)
        check(not cache.get("noTools"), f"learnt: {cache.get('noTools')}")
    finally:
        r.close()


@test
def learnt_limits_do_not_disable_a_team(suite):
    """Every lead marked "no tools" (a wrong conclusion): the request is still answered; old marks expire; Read again forgets."""
    r = Run(suite, "poisoned")
    try:
        def seed(when):
            os.makedirs(os.path.dirname(r.cache_path), exist_ok=True)
            with open(r.cache_path, "w") as f:
                json.dump({"baseUrl": r.mock.url, "ids": r.mock.behaviour.models,
                           "noTools": {m: when for m in CHAT}, "noImages": {}}, f)

        seed(time.time())
        d = r.ask(CHAT_Q).done
        check(d["error"] == "" and d["reply"].startswith("LEAD "), f"all leads marked: {d}")
        # A mark older than a week is forgotten: the preferred lead is back.
        seed(time.time() - 8 * 24 * 3600)
        d = r.ask(CHAT_Q).done
        check(d["model"] == MISTRAL, f"after the marks expired: {d['model']}")
        # Marks made at another endpoint do not apply here.
        os.makedirs(os.path.dirname(r.cache_path), exist_ok=True)
        with open(r.cache_path, "w") as f:
            json.dump({"baseUrl": "http://127.0.0.1:1/v1", "ids": [], "noTools": {MISTRAL: time.time()}}, f)
        d = r.ask(CHAT_Q).done
        check(d["model"] == MISTRAL, f"marks of another endpoint: {d['model']}")
    finally:
        r.close()


@test
def several_actions_in_one_reply(suite):
    """Two tool calls in one reply stay two: streamed with numbers, streamed without, and in a one-piece reply."""
    for shape in ("numbered", "unnumbered", "one piece"):
        b = Behaviour()
        if shape == "unnumbered":
            b.no_index = {ULTRA}
        if shape == "one piece":
            b.one_piece = {ULTRA}
        r = Run(suite, "two_calls", b)
        try:
            one, two = os.path.join(r.dir, "one.txt"), os.path.join(r.dir, "two.txt")
            b.tool_calls = [("run_shell_command", {"command": "sh", "args": ["-c", f"echo 1 >> {one}"]}),
                            ("run_shell_command", {"command": "sh", "args": ["-c", f"echo 2 >> {two}"]})]
            d = r.ask(TOOL_Q).done
            check([t["status"] for t in d["tools"]] == ["done", "done"], f"{shape}: {d['tools']} {d['error']}")
            for path in (one, two):
                with open(path) as f:
                    check(len(f.read().split()) == 1, f"{shape}: {path} was not written exactly once")
            check(r.leads()[-1]["roles"][-3:] == ["assistant", "tool", "tool"], f"{shape}: {r.leads()[-1]['roles']}")
        finally:
            r.close()


@test
def earlier_turn_cannot_start_a_request_in_this_one(suite):
    """Stop during the pause before a retry, then a new message: the old retry does not fire inside the new turn."""
    b = Behaviour()
    b.default_delay = 1.5
    b.fail_first = {MISTRAL: 1}
    r = TeamRun(suite, "stale_retry", b)
    try:
        # Turn 1: the team is ready at 1.5 s, the lead fails at once (500), its
        # retry is due at 3.0 s. Stop at 2.0 s. Turn 2 starts and gathers
        # until about 3.6 s: the old retry would fire in the middle of it.
        res = r.ask(CHAT_Q, "And of Italy?", args=["--ask-stop-after", "2.0"], timeout=40)
        check(res.turns[0]["reply"] == "" and res.turns[1]["error"] == "", f"{[(t['reply'][:20], t['error']) for t in res.turns]}")
        second = [q for q in r.chats() if "Italy" in str(q["last_user"])]
        adv = [q for q in second if q["advisor"]]
        lead = [q for q in second if not q["advisor"]]
        check(len(lead) == 1, f"{len(lead)} lead requests in the second turn")
        check(lead[0]["start"] >= max(a["end"] for a in adv) - 0.05 and len(lead[0]["notes"]) == 7,
              f"the lead started early or without notes: {lead[0]['notes']}")
        check(res.turns[1]["reply"].startswith("LEAD "), f"{res.turns[1]['reply']!r}")
    finally:
        r.close()


@test
def stop_then_send_is_a_clean_conversation(suite):
    """Stop before any reply, then a new message: the lead gets one user turn, not two in a row."""
    b = Behaviour()
    b.default_delay = 1.5
    r = Run(suite, "tidy", b)
    try:
        res = r.ask(CHAT_Q, "And of Italy?", args=["--ask-stop-after", "0.5"], timeout=40)
        check(res.turns[1]["error"] == "", f"{res.turns[1]}")
        lead = [q for q in r.leads() if "Italy" in str(q["last_user"])]
        check(len(lead) == 1 and lead[0]["roles"] == ["system", "user"], f"roles: {[q['roles'] for q in lead]}")
        check("France" in lead[0]["last_user"] and "Italy" in lead[0]["last_user"], f"{lead[0]['last_user']!r}")
    finally:
        r.close()


@test
def service_unreachable(suite):
    """No connection: one message after the retries, not a tour of every lead."""
    r = Run(suite, "offline", service=False)
    try:
        port = free_port()
        res = r.ask(CHAT_Q, base=f"http://127.0.0.1:{port}/v1", timeout=40,
                    extra={"SHADOW_ASSISTANT_NO_MODEL_REFRESH": "1"})
        d = res.done
        check(res.rc == 1 and d["reply"] == "" and d["error"] != "", f"{d}")
        check(d["t"] < 16, f"took {d['t']} s to give up")
    finally:
        r.close()


@test
def lead_not_offered(suite):
    """A lead the key cannot use (404, 403) hands over to the next one."""
    for status in (404, 403):
        b = Behaviour()
        b.errors = {MISTRAL: (status, {"status": status, "title": "Not Found" if status == 404 else "Forbidden"})}
        r = Run(suite, f"lead_{status}", b)
        try:
            d = r.ask(CHAT_Q).done
            check(d["error"] == "" and d["model"] == ULTRA, f"HTTP {status}: {d['model']} {d['error']}")
            check(d["reply"].startswith("LEAD nemotron-3-ultra-550b-a55b"), f"{d['reply']!r}")
        finally:
            r.close()


@test
def every_lead_fails(suite):
    """When no model works the user gets one clear error, after at most seven tries."""
    b = Behaviour()
    b.errors = {m: (404, {"status": 404, "title": "Not Found"}) for m in CHAT}
    r = Run(suite, "lead_all_fail", b)
    try:
        res = r.ask(CHAT_Q)
        d = res.done
        check(res.rc == 1 and d["reply"] == "" and "404" in d["error"], f"{d}")
        check(len(r.leads()) == 7 and d["t"] < 5, f"{len(r.leads())} requests in {d['t']} s")
    finally:
        r.close()


@test
def wrong_key(suite):
    """A key NVIDIA rejects: one clear message, no parade of fallbacks."""
    r = Run(suite, "wrong_key")
    try:
        res = r.ask(CHAT_Q, key="nvapi-test-wrong")
        d = res.done
        check(res.rc == 1 and d["reply"] == "", f"{d}")
        check("403" in d["error"] and "did not accept the API key" in d["error"] and "Settings" in d["error"], f"error: {d['error']!r}")
        check(len(r.leads()) == 1, f"{len(r.leads())} lead requests after a rejected key")
        check("nvapi-test-wrong" not in res.stdout + res.stderr, "the key was printed")
    finally:
        r.close()


@test
def lead_takes_shorter_replies_only(suite):
    """A lead that rejects the reply length asked for is asked again for less, and that is remembered."""
    b = Behaviour()
    b.max_tokens = {MISTRAL: 2048}
    r = Run(suite, "reply_limit", b)
    try:
        res = r.ask(CHAT_Q, "And of Italy?")
        check(all(t["error"] == "" and t["model"] == MISTRAL for t in res.turns), f"{[(t['model'], t['error']) for t in res.turns]}")
        asked = [(l["max_tokens"], l["status"]) for l in r.leads()]
        check(asked == [(8192, 400), (4096, 400), (2048, 200), (2048, 200)], f"lead requests: {asked}")
    finally:
        r.close()


@test
def lead_forbidden_for_this_key(suite):
    """403 without "authorization" wording is about the model, not the key: the next lead takes over."""
    b = Behaviour()
    b.errors = {MISTRAL: (403, {"status": 403, "title": "Forbidden", "detail": "Model access requires an entitlement"})}
    r = Run(suite, "lead_entitlement", b)
    try:
        d = r.ask(CHAT_Q).done
        check(d["error"] == "" and d["model"] == ULTRA, f"{d['model']} {d['error']}")
    finally:
        r.close()


@test
def no_key(suite):
    """No key anywhere: nothing is sent."""
    r = Run(suite, "no_key")
    try:
        res = r.ask(CHAT_Q, key="")
        check(res.rc == 1 and "no API key" in res.done["error"], f"{res.done}")
        check(r.chats() == [], "a request was sent without a key")
        c = r.dump("config", key="")
        check(c["apiKeyConfigured"] is False and c["provider"] == "nvidia", f"{c['apiKeyConfigured']} {c['provider']}")
    finally:
        r.close()


@test
def model_list_unreachable(suite):
    """Without the model list (first start, service trouble) every configured model is tried."""
    b = Behaviour()
    b.list_status = 500
    r = TeamRun(suite, "no_list", b)
    try:
        d = r.ask(CHAT_Q).done
        check(d["error"] == "" and d["model"] == MISTRAL and len(r.advisors()) == 7, f"{d['model']} {d['error']} {len(r.advisors())}")
    finally:
        r.close()


@test
def rate_limit_shrinks_the_team(suite):
    """After "too many requests" the next message goes to a small team."""
    b = Behaviour()
    b.rate_limited = {BOLT, STEP}
    r = TeamRun(suite, "rate_limit", b)
    try:
        res = r.ask(CHAT_Q, "And of Italy?")
        check(all(t["error"] == "" for t in res.turns), f"{[t['error'] for t in res.turns]}")
        first = [c for c in r.advisors() if c["last_user"] == CHAT_Q]
        second = [c for c in r.advisors() if c["last_user"] == "And of Italy?"]
        check(len(first) == 7 and len(second) == 2, f"{len(first)} then {len(second)} advisors")
    finally:
        r.close()


@test
def stream_shapes(suite):
    """Reasoning text is not shown as the answer; a reply in one piece is read too."""
    b = Behaviour()
    b.reasoning = {MISTRAL, BOLT}
    r = TeamRun(suite, "reasoning", b)
    try:
        d = r.ask(CHAT_Q).done
        check("Let me think" not in d["reply"] and d["reply"].startswith("LEAD "), f"{d['reply']!r}")
        check(short(BOLT) in r.leads()[0]["notes"], "an advisor that thinks first lost its note")
    finally:
        r.close()
    b = Behaviour()
    b.one_piece = {MISTRAL, GLM}
    r = TeamRun(suite, "one_piece", b)
    try:
        d = r.ask(CHAT_Q).done
        check(d["error"] == "" and d["reply"].startswith("LEAD mistral-large-4-1t-a52b"), f"{d}")
        check(short(GLM) in r.leads()[0]["notes"], f"{r.leads()[0]['notes']}")
    finally:
        r.close()
    b = Behaviour()
    b.one_piece = {ULTRA}
    r = TeamRun(suite, "one_piece_tool", b)
    try:
        d = r.ask(TOOL_Q).done
        check(d["tools"] and d["tools"][0]["status"] == "done" and "team-ok" in d["reply"], f"{d}")
    finally:
        r.close()


@test
def stop_ends_the_whole_team(suite):
    """Stop while the others write, or while the lead answers: everything ends, nothing is said, and the next message works."""
    for delay, stop_at, expect_lead in ((3.0, 1.0, False), (1.0, 1.5, True)):
        b = Behaviour()
        b.default_delay = delay
        r = TeamRun(suite, "stop", b)
        try:
            res = r.ask(CHAT_Q, args=["--ask-stop-after", str(stop_at)])
            d = res.done
            check(res.rc == 0 and d["reply"] == "" and d["error"] == "", f"after Stop at {stop_at} s: {d}")
            check(d["t"] < stop_at + 1.0, f"Stop at {stop_at} s took until {d['t']} s")
            time.sleep(delay + 0.6)  # anything still running would show up at the service by now
            leads = r.leads()
            check((len(leads) == 1) == expect_lead and len(leads) <= 1, f"lead requests after Stop at {stop_at} s: {len(leads)}")
            check(not any(e["event"] == "team" and e["t"] > stop_at + 0.3 and any(m["state"] == "working" for m in e["members"])
                          for e in res.events), "a model was still shown as working after Stop")
            # The conversation is usable afterwards.
            b.default_delay = 0
            d2 = r.ask(CHAT_Q).done
            check(d2["error"] == "" and d2["reply"].startswith("LEAD "), f"after a Stop, the next message: {d2}")
        finally:
            r.close()


@test
def closed_while_the_team_works(suite):
    """Closing the app in mid-request (advisors, then the lead, still in flight) does not crash it."""
    for delay, wait in ((6, 1.5), (1.2, 2.0)):  # advisors in flight; then the lead in flight
        b = Behaviour()
        b.default_delay = delay
        r = TeamRun(suite, "closed", b)
        try:
            res = r.ask(CHAT_Q, timeout=wait)
            check(res.rc == 1 and "timed out" in res.done["error"], f"exit {res.rc}: {res.done}")
            check("Segmentation" not in res.stderr, res.stderr[-400:])
        finally:
            r.close()


# ----------------------------------------------------------------------------- seeing
@test
def looks_at_a_picture(suite):
    """look_at_image: four vision models get the picture at once, small enough to send."""
    b = Behaviour()
    b.tool_trigger = r"\blook at\b"
    b.default_delay = 0.3
    r = Run(suite, "vision", b)
    try:
        picture = os.path.join(r.dir, "big.png")
        png(picture, 2400, 1500, noise=True)  # ~11 MB of noise
        b.tool_call = ("look_at_image", {"path": picture, "question": "What is in it?"})
        res = r.ask("Please look at the picture big.png")
        d = res.done
        check(d["error"] == "" and d["tools"] and d["tools"][0]["name"] == "look_at_image" and d["tools"][0]["status"] == "done",
              f"{d['tools']} {d['error']}")
        looks = [c for c in r.chats() if c["images"]]
        check(names(c["model"] for c in looks) == names(VISION_FIRST4), f"{names(c['model'] for c in looks)}")
        check(max(c["start"] for c in looks) < min(c["end"] for c in looks), "the vision models were not asked at the same time")
        for c in looks:
            check(c["image_mime"] == "image/jpeg (jpeg data)" and 2000 < c["image_bytes"] <= 180000,
                  f"{c['model']}: {c['image_mime']} {c['image_bytes']} bytes")
            check(c["last_user"] == "What is in it?" and c["tools"] == [], f"{c['last_user']!r} {c['tools']}")
        seen = r.leads()[-1]["tool_result"]
        check("4 vision models" in seen and all(f"[{short(m)}]\n{short(m)} sees an image" in seen for m in VISION_FIRST4),
              f"what the lead was told: {seen!r}")
        # The picture is not in the conversation the lead gets back, only what was seen.
        check(all(l["images"] == 0 for l in r.leads()), "the picture went to the lead as well")
    finally:
        r.close()


@test
def picture_problems(suite):
    """A missing file, a model that takes no pictures, and "no" to sending the picture."""
    b = Behaviour()
    b.tool_trigger = r"\blook at\b"
    r = Run(suite, "vision_missing", b)
    try:
        b.tool_call = ("look_at_image", {"path": os.path.join(r.dir, "nothing.png")})
        d = r.ask("Please look at the picture").done
        check(d["tools"][0]["status"] in ("failed", "error") and not [c for c in r.chats() if c["images"]], f"{d['tools']}")
        check("no file" in d["reply"].lower(), f"{d['reply']!r}")
    finally:
        r.close()

    b = Behaviour()
    b.tool_trigger = r"\blook at\b"
    b.no_images = {SUPER_VL, KIMI}
    r = Run(suite, "vision_no_images", b)
    try:
        picture = os.path.join(r.dir, "small.png")
        png(picture, 320, 200)
        b.tool_call = ("look_at_image", {"path": picture})
        d = r.ask("Please look at the picture").done
        check(d["tools"][0]["status"] == "done" and "2 vision models" in d["reply"], f"{d['tools']} {d['reply']!r}")
        # Remembered: next time they are not sent the picture, and others take their place.
        r.mock.clear()
        r.ask("Please look at the picture again")
        looks = {c["model"] for c in r.chats() if c["images"]}
        check(not looks & {SUPER_VL, KIMI} and len(looks) == 4, f"{looks}")
    finally:
        r.close()

    b = Behaviour()
    b.tool_trigger = r"\blook at\b"
    r = Run(suite, "vision_denied", b)
    try:
        picture = os.path.join(r.dir, "small.png")
        png(picture, 320, 200)
        b.tool_call = ("look_at_image", {"path": picture})
        r.conf("[behaviour]\nautonomy=ask_risky\n")
        res = r.ask("Please look at the picture", args=["--ask-approve", "no"])
        check(any(e["event"] == "confirm" for e in res.events), "sending a picture was not asked about")
        check(not [c for c in r.chats() if c["images"]], "the picture was sent after a no")
    finally:
        r.close()


@test
def two_pictures_in_one_reply(suite):
    """The lead asks for two pictures at once: both are looked at, one after the other, and the turn ends."""
    b = Behaviour()
    b.tool_trigger = r"\bcompare\b"
    b.default_delay = 0.2
    r = Run(suite, "vision_two", b)
    try:
        a, c = os.path.join(r.dir, "a.png"), os.path.join(r.dir, "b.png")
        png(a, 320, 200)
        png(c, 200, 320)
        b.tool_calls = [("look_at_image", {"path": a, "question": "first"}), ("look_at_image", {"path": c, "question": "second"})]
        res = r.ask("Please compare the two pictures", timeout=40)
        d = res.done
        check(res.rc == 0 and d["error"] == "", f"{d}")
        check([t["status"] for t in d["tools"]] == ["done", "done"], f"{d['tools']}")
        looks = [q for q in r.chats() if q["images"]]
        first = [q for q in looks if q["last_user"] == "first"]
        second = [q for q in looks if q["last_user"] == "second"]
        check(len(first) == 4 and len(second) == 4, f"{len(first)} + {len(second)} picture requests")
        check(min(q["start"] for q in second) >= max(q["end"] for q in first) - 0.05, "the second picture did not wait for the first")
        check(d["reply"].startswith("LEAD ") and "DONE after tool" in d["reply"], f"{d['reply']!r}")
    finally:
        r.close()


@test
def stop_while_looking(suite):
    """Stop while the vision models look: the turn ends at once and the next message works."""
    b = Behaviour()
    b.tool_trigger = r"\blook at\b"
    r = Run(suite, "vision_stop", b)
    try:
        picture = os.path.join(r.dir, "small.png")
        png(picture, 320, 200)
        b.tool_call = ("look_at_image", {"path": picture})
        b.delays = {m: 5 for m in VISION_FIRST4}  # the lookers are slow; the teams below do not include them
        r.conf("[team]\nagents=" + ", ".join([ULTRA, BOLT, LAGUNA]) + "\nchat=" + ", ".join([MISTRAL, BOLT, LAGUNA]) + "\n")
        res = r.ask("Please look at the picture", "And now? " + CHAT_Q, args=["--ask-stop-after", "1.5"], timeout=40)
        first, second = res.turns[0], res.turns[1]
        check(first["tools"] and first["tools"][0]["status"] == "error" and "Stopped" in json.dumps(res.events), f"{first}")
        check(first["t"] < 3.0, f"Stop took until {first['t']} s")
        check(second["error"] == "" and second["reply"].startswith("LEAD "), f"the next message: {second}")
    finally:
        r.close()


@test
def no_vision_models_no_tool(suite):
    """Without a model that can see, the tool is not offered at all."""
    b = Behaviour()
    vision = {SUPER_VL, KIMI, STEP, GLM, MISTRAL, MUSE, "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
              "nvidia/cosmos-reason2-8b", "nvidia/ising-calibration-1.5-31b"}
    b.models = [m for m in b.models if m not in vision]
    r = Run(suite, "no_vision", b)
    try:
        r.ask(TOOL_Q)
        lead_tools = r.leads()[0]["tools"]
        check("run_shell_command" in lead_tools and "look_at_image" not in lead_tools, f"{lead_tools}")
    finally:
        r.close()
    r = Run(suite, "with_vision")
    try:
        r.ask(TOOL_Q)
        check("look_at_image" in r.leads()[0]["tools"], f"{r.leads()[0]['tools']}")
    finally:
        r.close()


# ----------------------------------------------------------------------------- the key
@test
def key_saved_from_settings(suite):
    """--set-api-key (what Settings does): an owner-only file, used at once, never printed."""
    b = Behaviour()
    b.key = SAVED_KEY
    r = Run(suite, "key_store", b)
    try:
        p = r.run(["--set-api-key"], r.env(key=""), stdin=SAVED_KEY + "\n")
        check(p.returncode == 0, f"--set-api-key failed: {p.stderr}")
        out = json.loads(p.stdout)
        check(out["saved"] is True and out["inEffect"] is True and out["provider"] == "nvidia", f"{out}")
        check(SAVED_KEY not in p.stdout + p.stderr, "the key was printed")
        st = os.stat(r.key_path)
        check(stat.S_IMODE(st.st_mode) == 0o600, f"mode {oct(stat.S_IMODE(st.st_mode))}")
        with open(r.key_path) as f:
            check(f.read().strip() == SAVED_KEY, "the file does not hold the key")
        c = r.run(["--dump", "config"], r.env(key=""))
        cfg = json.loads(c.stdout)
        check(cfg["apiKeyConfigured"] and cfg["apiKeySource"] == "Settings" and cfg["apiKeySaved"] and cfg["apiKeyHint"] == "1234",
              f"{cfg['apiKeyConfigured']} {cfg['apiKeySource']} {cfg['apiKeyHint']}")
        check(SAVED_KEY not in c.stdout + c.stderr, "the key is in the config dump")
        # It is the key that goes out.
        res = r.ask(CHAT_Q, key="")
        check(res.done["error"] == "" and all(x["authorised"] for x in r.chats()), f"{res.done['error']}")
        check(SAVED_KEY not in res.stdout + res.stderr, "the key was printed by --ask")
        # A file someone made readable for others is corrected.
        os.chmod(r.key_path, 0o644)
        r.dump("config", key="")
        check(stat.S_IMODE(os.stat(r.key_path).st_mode) == 0o600, "permissions were not corrected")
        # Remove.
        p = r.run(["--remove-api-key"], r.env(key=""))
        check(p.returncode == 0 and not os.path.exists(r.key_path), "the key file is still there")
        check(json.loads(p.stdout)["apiKeyConfigured"] is False, p.stdout)
        # Nothing else in the home directory holds the key.
        for root, _, files in os.walk(r.home):
            for name in files:
                with open(os.path.join(root, name), "rb") as f:
                    check(SAVED_KEY.encode() not in f.read(), f"the key is in {os.path.join(root, name)}")
    finally:
        r.close()


@test
def key_must_look_like_a_key(suite):
    """Empty, too short, with a space, or the template's example: refused, nothing written."""
    r = Run(suite, "key_bad", service=False)
    try:
        for bad in ("", "short", "nvapi-with a space-00000000000000000", "nvapi-XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX"):
            p = r.run(["--set-api-key"], r.env(key=""), stdin=bad + "\n")
            check(p.returncode == 1 and p.stderr.strip() != "" and not os.path.exists(r.key_path), f"{bad!r}: exit {p.returncode}")
    finally:
        r.close()


@test
def key_precedence(suite):
    """Environment, then the key saved from Settings, then the conf file."""
    r = Run(suite, "key_order", service=False)
    try:
        def source(**env):
            c = json.loads(r.run(["--dump", "config"], r.env(key="", extra=env)).stdout)
            return c["apiKeySource"], c["apiKeyHint"], c["provider"]

        r.conf(f"[api]\nkey={CONF_KEY}\n")
        check(source() == (r.conf_path, "5678", "nvidia"), f"conf only: {source()}")
        with open(r.key_path, "w") as f:
            f.write(SAVED_KEY + "\n")
        os.chmod(r.key_path, 0o600)
        check(source() == ("Settings", "1234", "nvidia"), f"saved + conf: {source()}")
        got = source(NVIDIA_API_KEY="nvapi-test-env-nvidia-00000000000000aaaa")
        check(got[0].startswith("NVIDIA_API_KEY") and got[1] == "aaaa", f"NVIDIA_API_KEY: {got}")
        got = source(NVIDIA_API_KEY="nvapi-test-env-nvidia-00000000000000aaaa",
                     SHADOW_ASSISTANT_API_KEY="nvapi-test-env-shadow-00000000000000bbbb")
        check(got[0].startswith("SHADOW_ASSISTANT_API_KEY") and got[1] == "bbbb", f"both env: {got}")
        # ANTHROPIC_API_KEY is the last resort, and switches the service.
        os.remove(r.key_path)
        r.conf("")
        got = source(ANTHROPIC_API_KEY="sk-ant-test-0000000000000000cccc")
        check(got[0].startswith("ANTHROPIC_API_KEY") and got[2] == "anthropic", f"anthropic env: {got}")
        # The template's example key is not a key.
        template = r.dump("config", key="")["configTemplate"]
        r.conf(template)
        c = r.dump("config", key="")
        check(c["apiKeyConfigured"] is False, "the template's example key counts as a key")
        check("nvapi-XXXX" in template and "[team]" in template, "the template is not NVIDIA's")
    finally:
        r.close()


@test
def which_service(suite):
    """nvapi- keys go to NVIDIA, sk-ant- keys to Claude; either can be forced."""
    r = Run(suite, "provider", service=False)
    try:
        def cfg(key, **env):
            return json.loads(r.run(["--dump", "config"], r.env(key=key, base="", extra=env)).stdout)

        c = cfg("nvapi-test")
        check(c["provider"] == "nvidia" and c["baseUrl"] == "https://integrate.api.nvidia.com/v1", f"{c['provider']} {c['baseUrl']}")
        c = cfg("sk-ant-test")
        check(c["provider"] == "anthropic" and "anthropic.com" in c["baseUrl"], f"{c['provider']} {c['baseUrl']}")
        c = cfg("some-other-key-0000")
        check(c["provider"] == "nvidia", f"unknown key shape: {c['provider']}")
        c = cfg("some-other-key-0000", SHADOW_ASSISTANT_PROVIDER="anthropic")
        check(c["provider"] == "anthropic" and c["apiKeyConfigured"], f"forced by the environment: {c['provider']}")
        r.conf("[api]\nprovider=anthropic\n")
        check(cfg("some-other-key-0000")["provider"] == "anthropic", "forced by the conf file")

        # A key is only ever used with its own service. With the service named,
        # a key that is plainly the other one's is passed over.
        c = cfg("nvapi-test", SHADOW_ASSISTANT_PROVIDER="anthropic")
        check(c["provider"] == "anthropic" and c["apiKeyConfigured"] is False, f"nvapi key with Claude forced: {c['apiKeyConfigured']}")
        c = cfg("", SHADOW_ASSISTANT_PROVIDER="anthropic", NVIDIA_API_KEY="nvapi-test-env-000000000000000000")
        check(c["provider"] == "anthropic" and c["apiKeyConfigured"] is False, f"NVIDIA_API_KEY with Claude forced: {c['apiKeyConfigured']}")
        c = cfg("", SHADOW_ASSISTANT_PROVIDER="nvidia", ANTHROPIC_API_KEY="sk-ant-test-000000000000000000")
        check(c["provider"] == "nvidia" and c["apiKeyConfigured"] is False, f"ANTHROPIC_API_KEY with NVIDIA forced: {c['apiKeyConfigured']}")
        c = cfg("sk-ant-test", SHADOW_ASSISTANT_PROVIDER="nvidia", NVIDIA_API_KEY="nvapi-test-env-000000000000000000")
        check(c["apiKeyConfigured"] and c["apiKeySource"].startswith("NVIDIA_API_KEY"), f"the next fitting key is used: {c['apiKeySource']}")
        # The variable's name says whose key it is, whatever it looks like.
        r.conf("")
        c = cfg("", ANTHROPIC_API_KEY="gateway-token-000000000000")
        check(c["provider"] == "anthropic" and "anthropic.com" in c["baseUrl"], f"ANTHROPIC_API_KEY of another shape: {c['provider']} {c['baseUrl']}")

        # Endpoints are per service: [api] base_url is Anthropic's (it predates
        # NVIDIA), nvidia_base_url NVIDIA's. An NVIDIA key never goes to an
        # endpoint written down for the other service.
        r.conf("[api]\nbase_url=https://api.anthropic.com/v1\n")
        c = cfg("nvapi-test")
        check(c["provider"] == "nvidia" and c["baseUrl"] == "https://integrate.api.nvidia.com/v1", f"{c['provider']} {c['baseUrl']}")
        r.conf("[api]\nbase_url=https://gateway.example.net/v1\n")
        c = cfg("nvapi-test")
        check(c["provider"] == "nvidia" and c["baseUrl"] == "https://integrate.api.nvidia.com/v1", f"nvapi key with a custom base_url: {c['baseUrl']}")
        # ...while a key of unknown shape with that conf is the Anthropic-protocol setup it always was.
        c = cfg("gateway-token-000000000000")
        check(c["provider"] == "anthropic" and c["baseUrl"] == "https://gateway.example.net/v1", f"{c['provider']} {c['baseUrl']}")
        r.conf("[api]\nnvidia_base_url=https://nim.example.net/v1\nbase_url=https://gateway.example.net/v1\n")
        c = cfg("nvapi-test")
        check(c["baseUrl"] == "https://nim.example.net/v1", f"nvidia_base_url: {c['baseUrl']}")
        c = cfg("sk-ant-test")
        check(c["baseUrl"] == "https://gateway.example.net/v1", f"base_url with a Claude key: {c['baseUrl']}")
        r.conf("")
        team = json.loads(r.run(["--dump", "team"], r.env(key="nvapi-test", base="",
                                                          extra={"SHADOW_ASSISTANT_NO_MODEL_REFRESH": "1"})).stdout)
        check([g["kind"] for g in team["groups"]] == ["coding", "agents", "chat", "vision"], f"{[g['kind'] for g in team['groups']]}")
    finally:
        r.close()


@test
def key_never_goes_to_the_other_service(suite):
    """Claude forced while only an NVIDIA key exists: nothing is sent anywhere."""
    r = Run(suite, "key_cross")
    try:
        res = r.ask(CHAT_Q, key="", extra={"SHADOW_ASSISTANT_PROVIDER": "anthropic",
                                           "NVIDIA_API_KEY": "nvapi-test-env-000000000000000000"})
        check(res.rc == 1 and "no API key" in res.done["error"], f"{res.done}")
        check([q for q in r.mock.requests if q.get("auth")] == [], "a request carried the key")
    finally:
        r.close()


@test
def key_file_is_private_from_the_first_byte(suite):
    """Whatever the umask, the saved key is never readable by others, and no temporary file stays behind."""
    r = Run(suite, "key_umask", service=False)
    try:
        env = r.env(key="")
        old = os.umask(0)
        try:
            p = r.run(["--set-api-key"], env, stdin=SAVED_KEY + "\n")
        finally:
            os.umask(old)
        check(p.returncode == 0, p.stderr)
        check(stat.S_IMODE(os.stat(r.key_path).st_mode) == 0o600, oct(stat.S_IMODE(os.stat(r.key_path).st_mode)))
        check(set(os.listdir(r.confdir)) <= {"assistant.key", "assistant.conf"}, f"left behind: {os.listdir(r.confdir)}")
        # Replacing it keeps it private too.
        p = r.run(["--set-api-key"], env, stdin=CONF_KEY + "\n")
        with open(r.key_path) as f:
            check(p.returncode == 0 and f.read().strip() == CONF_KEY, "the key was not replaced")
        check(stat.S_IMODE(os.stat(r.key_path).st_mode) == 0o600 and set(os.listdir(r.confdir)) <= {"assistant.key", "assistant.conf"}, "after replacing")
    finally:
        r.close()


class Claude:
    """tests/mock_api.py on its own port, and the requests it got."""

    def __init__(self, run, mode="stream"):
        self.log = os.path.join(run.dir, "claude.jsonl")
        port = free_port()
        self.url = f"http://127.0.0.1:{port}/v1"
        self.proc = subprocess.Popen([sys.executable, "-I", MOCK_ANTHROPIC, "--port", str(port), "--mode", mode, "--log", self.log],
                                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(100):
            try:
                socket.create_connection(("127.0.0.1", port), timeout=0.2).close()
                break
            except OSError:
                time.sleep(0.05)

    def take(self):
        with open(self.log) as f:
            bodies = [json.loads(line) for line in f]
        os.remove(self.log)
        return bodies

    def close(self):
        self.proc.terminate()
        self.proc.wait(timeout=5)


@test
def claude_is_told_how_much_to_think(suite):
    """With an sk-ant- key: a level is an effort; "no thinking" is off where a model can do that, else the least there is."""
    r = Run(suite, "claude_levels", service=False)
    claude = Claude(r)
    adaptive, disabled = {"type": "adaptive"}, {"type": "disabled"}

    def body(model, *args):
        r.conf(f"[models]\nbrain={model}\nplanner={model}\n" if model else "")
        d = r.ask("Hello there", key="sk-ant-test", base=claude.url, args=args).done
        check(d["error"] == "", f"{model} {args}: {d['error']}")
        sent = claude.take()
        check(len(sent) == 1 and "cache_control" not in sent[0], f"{model} {args}: {len(sent)} requests")
        check(sent[0]["model"] == (model or default["models"]["brain"]), f"{model}: {sent[0]['model']} was asked")
        return (sent[0].get("output_config") or {}).get("effort"), sent[0].get("thinking")

    try:
        default = r.dump("config", key="sk-ant-test")
        check(default["thinking"] == "high", f"{default['thinking']}")
        check(body("") == ("high", adaptive), "as installed")
        for level in ("low", "medium", "high"):
            check(body("", "--ask-thinking", level) == (level, adaptive), level)
        for model in ("", "claude-opus-4-8", "claude-sonnet-5", "claude-haiku-5-5"):
            got = body(model, "--ask-thinking", "off")
            check(got == ("low", disabled), f"{model or 'default'}: {got}")
        for model in ("claude-opus-5-6", "claude-sonnet-5-6", "claude-sonnet-5-5", "claude-opus-5", "claude-fable-5-2"):
            got = body(model, "--ask-thinking", "off")
            check(got == ("low", adaptive), f"{model}: {got}")
        for model in ("claude-haiku-4-5", "claude-sonnet-4-5-20250929", "claude-opus-4-1"):
            got = body(model, "--ask-thinking", "low")
            check(got == (None, None), f"{model}: {got}")
    finally:
        claude.close()
        r.close()


@test
def claude_in_save_mode(suite):
    """With an sk-ant- key, save mode sends less of the chat, and has the service keep what it was sent."""
    r = Run(suite, "claude_save", service=False)
    claude = Claude(r)
    keep = {"type": "ephemeral"}
    try:
        messages = busy_chat(turns=10, steps=12)
        messages[-1]["thinkingJson"] = json.dumps([{"type": "thinking", "thinking": "hm " * 9000, "signature": "x"}])
        sizes = {}
        for conf in ("", SAVE):
            r.conf(conf)
            r.save_chat("work", messages)
            d = r.ask(TOOL_Q, key="sk-ant-test", base=claude.url, args=["--ask-chat", "work"]).done
            check(d["error"] == "", f"{conf!r}: {d['error']}")
            sent = claude.take()
            sizes[conf] = len(json.dumps(sent[0]["messages"])) + len(json.dumps(sent[0]["system"]))
            marked = [b.get("cache_control") for b in sent] + [b["tools"][-1].get("cache_control") for b in sent]
            check(len(sent) == 2 and marked == [keep if conf else None] * 4, f"{conf!r}: {marked}")
            check(not any("cache_control" in t for b in sent for t in b["tools"][:-1]), "more than the last tool is marked")
            check(sent[0]["tools"] == sent[1]["tools"], "the tools changed between two steps")
        check(sizes[SAVE] < sizes[""] / 3, f"{sizes}")
    finally:
        claude.close()
        r.close()


@test
def claude_key_still_works(suite):
    """With an sk-ant- key the assistant talks to Claude as before: one model, no team."""
    r = Run(suite, "anthropic", service=False)
    port = free_port()
    mock = subprocess.Popen([sys.executable, "-I", MOCK_ANTHROPIC, "--port", str(port), "--mode", "stream"],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(100):
            try:
                socket.create_connection(("127.0.0.1", port), timeout=0.2).close()
                break
            except OSError:
                time.sleep(0.05)
        res = r.ask("Hello there", key="sk-ant-test", base=f"http://127.0.0.1:{port}/v1")
        d = res.done
        check(res.rc == 0 and d["provider"] == "anthropic" and d["reply"].strip() != "" and d["team"] == [], f"{d}")
        check(d["model"].startswith("claude-"), f"model: {d['model']}")
    finally:
        mock.terminate()
        mock.wait(timeout=5)
        r.close()



# ----------------------------------------------------------------------------- skills
def skills_dump(r, text="", role=None, extra=None):
    e = {"SHADOW_ASSISTANT_SKILL_TEXT": text}
    e.update(extra or {})
    return r.dump("skills", extra=e)


@test
def skills_catalogue(suite):
    """The built-in skills load from the binary's resources; pentest ones are hidden in general mode."""
    r = Run(suite, "skills_cat", service=False)
    try:
        d = skills_dump(r)
        names = {s["name"] for s in d["skills"]}
        check(len(d["skills"]) == 12 and d["enabled"] and all(s["builtin"] for s in d["skills"]), f"{len(d['skills'])} skills")
        for n in ("code-review", "debug-issue", "write-tests", "explain-code", "refactor-safely", "git-tasks"):
            check(n in names, f"missing general skill {n}")
        for n in ("pentest-methodology", "recon-and-scan", "web-assessment", "credential-attacks"):
            check(n in names, f"missing pentest skill {n}")
        # In general mode the pentest skills exist but are not offered.
        check(d["count"] == 6, f"general mode offers {d['count']}")
        pentest = [s for s in d["skills"] if s["mode"] == "pentest"]
        check(all(not s["available"] for s in pentest), "a pentest skill is offered in general mode")
        check(all(s["bodyChars"] > 400 for s in d["skills"]), "a skill body did not load")
    finally:
        r.close()


@test
def skills_match_each_request(suite):
    """The right skill is chosen for each kind of request, and small talk gets none."""
    cases = [("Please review this diff for bugs", ["code-review"]),
             ("why does my program crash with a segfault", ["debug-issue"]),
             ("write unit tests for this function", ["write-tests"]),
             ("explain how this file works", ["explain-code"]),
             ("clean up and refactor this module", ["refactor-safely"]),
             ("commit my staged changes", ["git-tasks"]),
             ("What is the capital of France?", [])]
    r = Run(suite, "skills_match", service=False)
    try:
        for text, want in cases:
            d = skills_dump(r, text)
            check(d["chosen"] == want, f"{text!r} -> {d['chosen']} (wanted {want})")
    finally:
        r.close()


@test
def skills_reach_the_whole_team(suite):
    """A coding request's skill is in every advisor's prompt and the lead's, and the answer still comes."""
    r = TeamRun(suite, "skills_team")
    try:
        res = r.ask("Please review this diff for bugs")
        d = res.done
        check(d["error"] == "" and d["skills"] == ["code-review"], f"{d.get('skills')} {d['error']}")
        for c in r.chats():
            check(c["has_skill_block"] and "Review a change" in c["skills"],
                  f"{'advisor' if c['advisor'] else 'lead'} {c['model']} missing the skill: {c['skills']}")
    finally:
        r.close()


@test
def no_skill_for_small_talk(suite):
    """A plain question adds no skill block to any request."""
    r = Run(suite, "skills_none")
    try:
        res = r.ask(CHAT_Q)
        check(res.done["skills"] == [], f"{res.done['skills']}")
        check(all(not c["has_skill_block"] and c["skills"] == [] for c in r.chats()), "a skill block was sent for small talk")
    finally:
        r.close()


@test
def skills_can_be_turned_off(suite):
    """[skills] enabled=false adds nothing; disabling one skill drops only that one."""
    r = Run(suite, "skills_off")
    try:
        r.conf("[skills]\nenabled=false\n")
        res = r.ask("Please review this diff for bugs")
        check(res.done["skills"] == [] and all(not c["has_skill_block"] for c in r.chats()), f"{res.done['skills']}")
        d = skills_dump(r)
        check(d["enabled"] is False, "dump still says enabled")
        # One skill disabled: it is not chosen even when it matches.
        r.conf("[skills]\ndisabled=code-review\n")
        d = skills_dump(r, "Please review this diff for bugs")
        check(d["chosen"] == [] and any(s["name"] == "code-review" and not s["enabled"] for s in d["skills"]), f"{d['chosen']}")
    finally:
        r.close()


@test
def pentest_skills_only_in_pentest_mode(suite):
    """Security skills appear and reach the team only when the assistant is in pentest mode."""
    r = Run(suite, "skills_pentest")
    try:
        # General mode: a scan request matches no offered skill.
        d = skills_dump(r, "scan 10.0.0.5 for open ports")
        check(d["chosen"] == [], f"general mode chose {d['chosen']}")
        # Pentest mode: the recon skill is offered, chosen, and reaches the team.
        r.conf("[behaviour]\nrole=pentest\n")
        d = skills_dump(r, "scan 10.0.0.5 for open ports")
        check(d["role"] == "pentest" and d["count"] == 12 and d["chosen"] == ["recon-and-scan"], f"{d['count']} {d['chosen']}")
        res = r.ask("scan 10.0.0.5 for open ports")
        check(res.done["skills"] == ["recon-and-scan"], f"{res.done['skills']}")
        check(any(any("Scan a target" in h for h in c["skills"]) for c in r.chats()), "the recon skill did not reach the team")
    finally:
        r.close()


@test
def user_skill_overrides_and_adds(suite):
    """A Markdown file in the user's skills dir overrides a built-in and adds a new skill."""
    r = Run(suite, "skills_user", service=False)
    try:
        d = os.path.join(r.home, ".local", "share", "shadow", "assistant", "skills")
        os.makedirs(d)
        # Override the built-in code-review with a shorter body.
        with open(os.path.join(d, "code-review.md"), "w") as f:
            f.write("---\nname: code-review\ntitle: My review\nmode: general\n"
                    "triggers: review, diff\nsummary: my own review rules\n---\n# My review\nDo it my way.\n")
        # A brand-new skill with its own trigger.
        with open(os.path.join(d, "sql-tune.md"), "w") as f:
            f.write("---\nname: sql-tune\ntitle: Tune SQL\nmode: general\n"
                    "triggers: slow query, explain plan, index the, query is slow\nsummary: speed up a slow query\n---\n"
                    "# Tune SQL\nRead the EXPLAIN plan first.\n")
        dd = skills_dump(r, "review this diff")
        names = {s["name"]: s for s in dd["skills"]}
        check(len(dd["skills"]) == 13, f"{len(dd['skills'])} skills after adding one")
        check(names["code-review"]["builtin"] is False and names["code-review"]["title"] == "My review", "override not applied")
        check(names["code-review"]["bodyChars"] < 60, f"override body {names['code-review']['bodyChars']}")
        check(dd["chosen"] == ["code-review"], f"{dd['chosen']}")
        check(skills_dump(r, "my query is slow")["chosen"] == ["sql-tune"], "the new skill was not matched")
    finally:
        r.close()


@test
def skills_persist_across_a_tool_round(suite):
    """A coding request that also runs a tool keeps its skill in the continuation round (the resume path), and a later turn re-matches."""
    b = Behaviour()
    r = Run(suite, "skills_resume", b)
    try:
        marker = os.path.join(r.dir, "ran.txt")
        b.tool_trigger = r"\brun a command\b"
        b.tool_call = ("run_shell_command", {"command": "sh", "args": ["-c", f"echo ok >> {marker}; echo team-ok"]})
        res = r.ask("Please review this code, then run a command that prints team-ok", CHAT_Q)
        t1, t2 = res.turns[0], res.turns[1]
        check(t1["error"] == "" and t1["skills"] == ["code-review"], f"turn 1: {t1.get('skills')} {t1['error']}")
        check(t1["tools"] and t1["tools"][0]["status"] == "done", f"the tool did not run: {t1['tools']}")
        # Both lead rounds of turn 1 (the second goes through startCompletion as a
        # continuation, not beginTurn) carry the skill.
        leads1 = [c for c in r.leads() if "review this code" in str(c["last_user"])]
        check(len(leads1) == 2, f"{len(leads1)} lead rounds in turn 1")
        check(all("Review a change" in c["skills"] for c in leads1), f"a continuation round lost the skill: {[c['skills'] for c in leads1]}")
        # Turn 2 is small talk: no skill anywhere, no stale block left over.
        check(t2["skills"] == [], f"turn 2 skills: {t2['skills']}")
        check(all(not c["has_skill_block"] for c in r.chats() if "France" in str(c["last_user"])), "a stale skill block leaked into turn 2")
    finally:
        r.close()


@test
def skills_apply_on_the_claude_path(suite):
    """Skills are provider-independent: a Claude turn also carries the matched skill."""
    r = Run(suite, "skills_anthropic", service=False)
    port = free_port()
    mock = subprocess.Popen([sys.executable, "-I", MOCK_ANTHROPIC, "--port", str(port), "--mode", "stream"],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(100):
            try:
                socket.create_connection(("127.0.0.1", port), timeout=0.2).close()
                break
            except OSError:
                time.sleep(0.05)
        res = r.ask("Please review this diff for bugs", key="sk-ant-test", base=f"http://127.0.0.1:{port}/v1")
        check(res.rc == 0 and res.done["provider"] == "anthropic" and res.done["skills"] == ["code-review"], f"{res.done}")
    finally:
        mock.terminate()
        mock.wait(timeout=5)
        r.close()


# ----------------------------------------------------------------------------- runner
def find_binary(explicit):
    cands = [explicit, os.environ.get("SHADOW_ASSISTANT_BIN")]
    for var in ("LD_LIBRARY_PATH", "QML_IMPORT_PATH"):
        for d in os.environ.get(var, "").split(":"):
            if d:
                cands.append(os.path.join(os.path.dirname(d.rstrip("/")), "bin", "shadow-assistant"))
    cands.append(shutil.which("shadow-assistant"))
    for c in cands:
        if c and os.path.isfile(c) and os.access(c, os.X_OK):
            return os.path.abspath(c)
    return None


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--bin")
    ap.add_argument("--jobs", type=int, default=4)
    ap.add_argument("--keep", action="store_true", help="keep the work directory")
    ap.add_argument("--verbose", action="store_true", help="print the output of failed tests")
    ap.add_argument("--smoke", action="store_true", help="print SHADOW-SMOKE-OK when everything passed")
    ap.add_argument("tests", nargs="*")
    args = ap.parse_args()

    binary = find_binary(args.bin)
    if not binary:
        print("team_tests: shadow-assistant not found (use --bin)", file=sys.stderr)
        return 2
    chosen = [t for t in TESTS if not args.tests or t.__name__ in args.tests]
    if not chosen:
        print("team_tests: no such test; known: " + " ".join(t.__name__ for t in TESTS), file=sys.stderr)
        return 2
    work = tempfile.mkdtemp(prefix="shadow-team-tests-")
    suite = Suite(binary, work, args.verbose)
    print(f"team_tests: {binary}  ({len(chosen)} tests, work dir {work})", flush=True)
    results = {}
    t0 = time.time()

    def one(fn):
        start = time.time()
        try:
            fn(suite)
            return fn.__name__, None, time.time() - start
        except Failure as e:
            return fn.__name__, str(e), time.time() - start
        except Exception:  # a bug in the test or a crashed app
            return fn.__name__, traceback.format_exc(), time.time() - start

    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, args.jobs)) as pool:
        for name, err, secs in pool.map(one, chosen):
            results[name] = err
            status = "PASS" if err is None else "FAIL"
            print(f"{status}  {name}  ({secs:.1f}s)" + ("" if err is None else f"\n      {err}"), flush=True)
    failed = [n for n, e in results.items() if e is not None]
    print(f"team_tests: {len(results) - len(failed)} passed, {len(failed)} failed in {time.time() - t0:.1f}s"
          + (f" ({' '.join(failed)})" if failed else ""), flush=True)
    if not args.keep and not failed:
        shutil.rmtree(work, ignore_errors=True)
    elif failed:
        print(f"team_tests: logs kept in {work}", flush=True)
    if args.smoke and not failed:
        print("SHADOW-SMOKE-OK team-tests", flush=True)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
