"""End-to-end test: load the built extension in Chrome, serve a ProseMirror mock at chatgpt.com,
and check paste cleanup, Undo, the Trim preview, the badge and the popup stats.
Run: python3 -I test/e2e.py   (from the project root, after `node build.mjs`)
"""
import hashlib
import os
import sys
import tempfile
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
MOCK = ROOT / "test" / "mock"
SHOTS = ROOT / "test" / "shots"
SHOTS.mkdir(exist_ok=True)

LOG = "\n".join(
    ["2026-12-09 10:00:01 INFO server started"]
    + ["2026-12-09 10:00:02 WARN db pool exhausted, retrying"] * 30
    + ["", "", "", "Skip to content", "Advertisement", "2026-12-09 10:00:08 INFO done"]
)
VERBOSE = "Could you please explain what this log means? Thanks in advance!"

failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def ext_id(path: Path) -> str:
    h = hashlib.sha256(str(path).encode()).hexdigest()[:32]
    return "".join(chr(ord("a") + int(c, 16)) for c in h)


def pm_text(page):
    return page.evaluate("() => window.pmView.state.doc.textBetween(0, window.pmView.state.doc.content.size, '\\n', '\\n')")


with sync_playwright() as p:
    ctx = p.chromium.launch_persistent_context(
        user_data_dir=tempfile.mkdtemp(prefix="leanprompt-e2e-"),  # fresh profile: no stats from earlier runs
        executable_path="/usr/bin/google-chrome",
        headless=True,
        args=[f"--disable-extensions-except={DIST}", f"--load-extension={DIST}", "--headless=new", "--no-sandbox"],
        viewport={"width": 1280, "height": 800},
    )
    ctx.grant_permissions(["clipboard-read", "clipboard-write"], origin="https://chatgpt.com")

    def serve(route):
        name = route.request.url.split("chatgpt.com/", 1)[1].split("?")[0]
        if "." not in name:
            name = "index.html"  # every app route serves the mock chat page
        f = MOCK / name
        if f.exists():
            ctype = "text/html" if name.endswith(".html") else "application/javascript"
            route.fulfill(status=200, body=f.read_bytes(), headers={"content-type": ctype})
        else:
            route.fulfill(status=404, body=b"")

    ctx.route("https://chatgpt.com/**", serve)
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto("https://chatgpt.com/")
    page.wait_for_selector("#leanprompt-root", state="attached", timeout=15000)
    check(True, "content script injected on chatgpt.com")

    ed = page.locator("#prompt-textarea")
    ed.click()
    page.keyboard.type("Here is my log:")
    page.keyboard.press("Enter")

    # --- paste cleanup (real, trusted Ctrl+V) ---
    page.evaluate("t => navigator.clipboard.writeText(t)", LOG)
    page.keyboard.press("Control+V")
    page.wait_for_timeout(600)
    text = pm_text(page)
    check("[repeated 30x]" in text, "paste cleaned: repeated log lines collapsed")
    check("Skip to content" not in text and "Advertisement" not in text, "paste cleaned: boilerplate removed")
    check(text.startswith("Here is my log:"), "text typed before the paste is preserved")
    toast = page.locator("#leanprompt-root .toast")
    check(toast.is_visible(), "toast shown after cleanup")
    msg = page.locator("#leanprompt-root .msg").inner_text()
    print("   toast:", msg)
    check("tokens" in msg and "−" in msg, "toast reports token savings")
    page.wait_for_timeout(300)
    saved_label = page.locator("#leanprompt-root .saved").inner_text()
    print("   badge saved:", saved_label)
    check(page.locator("#leanprompt-root .saved").is_visible() and "saved" in saved_label, "badge shows tokens saved in this chat")
    page.screenshot(path=str(SHOTS / "1-paste-toast.png"))

    # --- undo ---
    page.locator("#leanprompt-root .undo").click()
    page.wait_for_timeout(400)
    text = pm_text(page)
    print("   after undo (first 300):", repr(text[:300]), "| WARN count:", text.count("WARN db pool exhausted"))
    print("   editorText view:", repr(page.evaluate("() => document.querySelector('#prompt-textarea').innerText.slice(0,200)")))
    check(text.count("WARN db pool exhausted") == 30 and "Skip to content" in text, "Undo restores the original paste")
    check(text.startswith("Here is my log:"), "Undo keeps surrounding text")
    page.wait_for_timeout(300)
    check(not page.locator("#leanprompt-root .saved").is_visible(), "Undo takes the saving back off the badge")

    # --- short paste is left alone ---
    page.evaluate("() => { const v = window.pmView; v.dispatch(v.state.tr.delete(0, v.state.doc.content.size)); }")
    ed.click()
    page.evaluate("t => navigator.clipboard.writeText(t)", "short   paste")
    page.keyboard.press("Control+V")
    page.wait_for_timeout(300)
    check(pm_text(page) == "short   paste", "short pastes are not touched")

    # --- badge ---
    page.wait_for_timeout(500)
    badge = page.locator("#leanprompt-root .badge")
    check(badge.is_visible(), "token badge visible")
    print("   badge:", badge.inner_text().replace("\n", " "))

    # --- Trim preview via shortcut ---
    page.evaluate("() => { const v = window.pmView; v.dispatch(v.state.tr.delete(0, v.state.doc.content.size)); }")
    ed.click()
    page.keyboard.type(VERBOSE)
    page.wait_for_timeout(300)
    page.keyboard.press("Alt+Shift+L")
    page.wait_for_timeout(400)
    overlay = page.locator("#leanprompt-root .trimview")
    check(overlay.is_visible(), "Alt+Shift+L opens the preview")
    print("   preview:", page.locator("#leanprompt-root .trimview .stats").inner_text().replace("\n", " "))
    page.screenshot(path=str(SHOTS / "2-preview.png"))
    page.locator("#leanprompt-root .apply").click()
    page.wait_for_timeout(400)
    text = pm_text(page)
    print("   after apply:", repr(text))
    check(text == "Explain what this log means?", "Apply replaces the prompt with the trimmed version")
    page.wait_for_timeout(300)
    check("saved" in page.locator("#leanprompt-root .saved").inner_text(), "applied trim counts toward this chat's savings")
    # sending the first message: ChatGPT moves "/" -> "/c/local-chatgpt:tmp" -> "/c/<id>" without a reload
    saved_before = page.locator("#leanprompt-root .saved").inner_text()
    page.evaluate("() => history.replaceState(null, '', '/c/local-chatgpt%3Aabc-123')")
    page.wait_for_timeout(1800)
    page.evaluate("() => history.replaceState(null, '', '/c/6b1a5497-aff8-83ec')")
    page.wait_for_timeout(1800)
    page.keyboard.type(" ")
    page.wait_for_timeout(400)
    saved_after = page.locator("#leanprompt-root .saved").inner_text()
    print("   saved before/after new-chat URL change:", saved_before, "/", saved_after)
    check(saved_after == saved_before and "saved" in saved_after, "this chat's savings carry over when a new chat gets its URL")
    page.keyboard.press("Backspace")
    page.evaluate("() => history.replaceState(null, '', '/')")
    page.wait_for_timeout(1800)

    # --- an already-lean prompt gets no Trim button, and the shortcut just says so ---
    page.wait_for_timeout(400)
    check(not page.locator("#leanprompt-root .trim").is_visible(), "no Trim button once the prompt is already lean")
    page.evaluate("() => { const v = window.pmView; v.dispatch(v.state.tr.delete(0, v.state.doc.content.size)); }")
    ed.click()
    page.keyboard.type("Explain AI to me")
    page.wait_for_timeout(600)
    check(page.locator("#leanprompt-root .badge").is_visible() and not page.locator("#leanprompt-root .trim").is_visible(), "short lean prompt: token count shown, no Trim button")
    page.keyboard.press("Alt+Shift+L")
    page.wait_for_timeout(400)
    check(not page.locator("#leanprompt-root .trimview").is_visible() and "already lean" in page.locator("#leanprompt-root .msg").inner_text(), "Alt+Shift+L on a lean prompt explains instead of opening an empty preview")
    page.locator("#leanprompt-root .ok").click()

    # --- Trim button + cancel leaves text unchanged ---
    page.evaluate("() => { const v = window.pmView; v.dispatch(v.state.tr.delete(0, v.state.doc.content.size)); }")
    ed.click()
    page.keyboard.type(VERBOSE)
    page.wait_for_timeout(600)
    check(page.locator("#leanprompt-root .trim").is_visible(), "wordy prompt shows the Trim button")
    print("   trim tooltip:", page.locator("#leanprompt-root .trim").get_attribute("title"))
    page.locator("#leanprompt-root .trim").click()
    page.wait_for_timeout(300)
    page.locator("#leanprompt-root .cancel").click()
    check(pm_text(page) == VERBOSE, "Cancel leaves the prompt unchanged")
    # the preview remembers the last level; if that level saves nothing here, open on one that does
    page.locator("#leanprompt-root .trim").click()
    page.wait_for_timeout(300)
    page.locator('#leanprompt-root .levels button[data-level="lossless"]').click()
    page.wait_for_timeout(300)
    page.locator("#leanprompt-root .cancel").click()
    page.locator("#leanprompt-root .trim").click()
    page.wait_for_timeout(400)
    opened = page.locator("#leanprompt-root .levels button.on").get_attribute("data-level")
    print("   reopened on:", opened)
    check(opened == "aggressive", "preview opens on a level that saves tokens, not a remembered one that saves nothing")
    page.locator('#leanprompt-root .levels button[data-level="aggressive"]').click()
    page.wait_for_timeout(200)
    page.locator("#leanprompt-root .cancel").click()

    # --- popup stats ---
    pop = ctx.new_page()
    pop.goto(f"chrome-extension://{ext_id(DIST)}/popup.html")
    pop.wait_for_timeout(500)
    saved = pop.locator("#saved").inner_text()
    print("   popup tokens saved:", saved, "| pastes:", pop.locator("#pastes").inner_text(), "| trims:", pop.locator("#opts").inner_text())
    check(int(saved.replace(",", "")) > 0, "popup shows tokens saved")
    # only the trim counts: the cleaned paste was undone
    check(pop.locator("#pastes").inner_text() == "0", "undone paste is not counted in the popup")
    check(pop.locator("#week").inner_text() == saved, "popup 'this week' matches today's savings")
    pop.set_viewport_size({"width": 320, "height": 560})
    pop.screenshot(path=str(SHOTS / "3-popup.png"))

    # --- tokenizer loaded lazily (dynamic import of the web-accessible chunk) ---
    page.bring_to_front()
    page.evaluate("() => { const v = window.pmView; v.dispatch(v.state.tr.delete(0, v.state.doc.content.size)); }")
    ed.click()
    page.keyboard.type("Could you please tell me hello? Thanks in advance!")
    page.wait_for_timeout(1500)
    page.keyboard.press("Alt+Shift+L")
    page.wait_for_timeout(500)
    note = page.locator("#leanprompt-root .note").inner_text()
    check("GPT-4o tokenizer" in note, f"exact tokenizer lazy-loaded ({note[:40]})")
    check(not page.locator('#leanprompt-root .levels button[data-level="smart"]').is_visible(), "Smart level hidden when on-device AI is unavailable")
    page.locator("#leanprompt-root .cancel").click()

    # --- Focus mode on a long paste ---
    page.evaluate("() => { const v = window.pmView; v.dispatch(v.state.tr.delete(0, v.state.doc.content.size)); }")
    page.evaluate("() => chrome.storage && 0")
    handbook = "\n\n".join([
        "## Leave policy\nEmployees get 24 days of paid leave per year. Unused leave carries over up to 10 days.",
        "## Travel\nBook flights through the portal. Economy class for trips under 6 hours.",
        "## Expenses\nSubmit receipts within 30 days. Meals are reimbursed up to 50 USD per day.",
        "## Security\nUse a password manager. Enable two-factor authentication on all accounts.",
        "## Remote work\nRemote work is allowed three days a week with manager approval.",
        "## Equipment\nLaptops are refreshed every three years. Monitors can be requested via IT.",
        "## Benefits\nHealth insurance covers spouse and two children. Gym membership is reimbursed.",
        "## Code of conduct\nTreat colleagues with respect. Report harassment to HR.",
    ] * 3)
    ed.click()
    page.evaluate("t => navigator.clipboard.writeText(t)", handbook)
    page.keyboard.press("Control+V")
    page.wait_for_timeout(500)
    page.locator("#leanprompt-root .ok").click() if page.locator("#leanprompt-root .toast").is_visible() else None
    page.keyboard.press("Enter")
    page.keyboard.type("How many unused leave days carry over?")
    page.wait_for_timeout(300)
    page.locator("#leanprompt-root .trim").click()
    page.wait_for_timeout(300)
    page.locator('#leanprompt-root .levels button[data-level="focus"]').click()
    page.wait_for_timeout(600)
    fq = page.locator("#leanprompt-root .fq").input_value()
    after = page.locator("#leanprompt-root .after").inner_text()
    print("   focus question:", fq, "| stats:", page.locator("#leanprompt-root .trimview .stats").inner_text().replace("\n", " "))
    check("leave" in fq.lower(), "Focus auto-detects the question")
    check("Leave policy" in after and "omitted by LeanPrompt Focus" in after and after.rstrip().endswith("carry over?"), "Focus keeps the relevant section and the question")
    page.screenshot(path=str(SHOTS / "4-focus.png"))
    page.locator('#leanprompt-root .levels button[data-level="aggressive"]').click()  # restore default level
    page.wait_for_timeout(200)
    page.locator("#leanprompt-root .cancel").click()

    # --- long chat: meter, handoff, new chat paste ---
    page.goto("https://chatgpt.com/c/abc123")
    page.wait_for_selector("#leanprompt-root", state="attached", timeout=15000)
    page.locator("#prompt-textarea").click()
    page.wait_for_timeout(3500)
    chat_label = page.locator("#leanprompt-root .chat").inner_text()
    print("   chat meter:", chat_label)
    check("chat" in chat_label and "k" in chat_label, "chat meter shows conversation size")
    check(page.locator("#leanprompt-root .newchat").is_visible(), "New chat button appears for a long conversation")
    page.locator("#leanprompt-root .newchat").click()
    page.wait_for_timeout(600)
    brief = page.locator("#leanprompt-root .brief").input_value()
    print("   handoff:", page.locator("#leanprompt-root .hstats").inner_text().replace("\n", " "))
    check("Original goal: I am building a payments API" in brief, "brief keeps the goal")
    check("```python\ndef charge(key, currency):" in brief, "rendered code is read back as a fenced block (latest version)")
    check("return db.get(key)\n" not in brief, "superseded version of the same function is dropped")
    check("Copy code" not in brief and "\nPython\n" not in brief, "code-block buttons and labels are not copied into the brief")
    check("port 8432" in brief, "a decision buried mid-answer survives")
    check("```python\nimport time\ndef backoff(attempt):\n    return 0.5 * 2 ** attempt\n```" in brief, "ChatGPT CodeMirror code block is read line by line with its language")
    check('```python\nprint("idempotency key")\n```' in brief, "Gemini-style language label becomes the fence language")
    check("Run code" not in brief and "\nRun\n" not in brief, "code-block toolbar text is not copied")
    # an editable code block in an answer is not the chat box: pastes there are left alone
    canceled = not page.evaluate("""() => { const el = document.querySelector('.cm-content'); const dt = new DataTransfer();
        dt.setData('text/plain', 'x\\n'.repeat(400) + 'Skip to content\\n'.repeat(5));
        return el.dispatchEvent(new ClipboardEvent('paste', {clipboardData: dt, bubbles: true, cancelable: true})); }""")
    check(not canceled, "pastes into a code block in an answer are not intercepted")
    pins = page.locator("#leanprompt-root .pins label")
    check(pins.count() == 24, f"pin list shows every message ({pins.count()})")
    pins.nth(3).locator("input").check()
    page.wait_for_timeout(400)
    brief = page.locator("#leanprompt-root .brief").input_value()
    check("Pinned messages (verbatim):" in brief and "point one for 1" in brief, "pinned message is kept word for word")
    page.screenshot(path=str(SHOTS / "5-handoff.png"))
    page.locator("#leanprompt-root .brief").fill(brief + "\nEXTRA NOTE 42")
    page.wait_for_timeout(300)
    check(page.locator("#leanprompt-root .edited").is_visible(), "editing the brief is shown")
    page.locator("#leanprompt-root .hopen").click()
    page.wait_for_url("https://chatgpt.com/", timeout=10000)
    page.wait_for_selector("#leanprompt-root", state="attached", timeout=15000)
    page.wait_for_timeout(2500)
    newtext = pm_text(page)
    check(newtext.startswith("I'm continuing an earlier conversation"), "brief pasted into the new chat")
    check("Most recent exchange (verbatim)" in newtext, "brief includes the verbatim last exchange")
    check("EXTRA NOTE 42" in newtext, "the edited brief is what gets pasted")

    # --- site check: a conversation that reads fine is reported as working ---
    page.goto("https://chatgpt.com/c/healthy-1")
    page.wait_for_selector("#leanprompt-root", state="attached", timeout=15000)
    page.wait_for_timeout(20000)
    pop.reload()
    pop.wait_for_timeout(500)
    sites = pop.locator("#sites").inner_text()
    print("   sites (healthy):", sites.replace("\n", " | "))
    check("ChatGPT" in sites and "✓ working" in sites, "popup reports ChatGPT as working")
    check(not page.locator("#leanprompt-root .toast").is_visible(), "no warning on a healthy page")

    # --- site check: simulated redesign, messages can't be read ---
    page.goto("https://chatgpt.com/c/broken-1")
    page.wait_for_selector("#leanprompt-root", state="attached", timeout=15000)
    page.wait_for_timeout(20000)
    warn = page.locator("#leanprompt-root .msg").inner_text() if page.locator("#leanprompt-root .toast").is_visible() else ""
    print("   warning:", warn[:120])
    check("can't read the messages" in warn, "user is told once when a site's layout breaks LeanPrompt")
    page.screenshot(path=str(SHOTS / "6-site-warning.png"))
    pop.reload()
    pop.wait_for_timeout(500)
    sites = pop.locator("#sites").inner_text()
    print("   sites (broken):", sites.replace("\n", " | "))
    check("can't read messages" in sites and pop.locator("#sitenote").is_visible(), "popup shows the problem and how to report it")
    pop.screenshot(path=str(SHOTS / "7-popup-site-problem.png"))
    # the warning is not repeated on the next broken page
    page.goto("https://chatgpt.com/c/broken-2")
    page.wait_for_selector("#leanprompt-root", state="attached", timeout=15000)
    page.wait_for_timeout(20000)
    check(not page.locator("#leanprompt-root .toast").is_visible(), "warning is not repeated")
    # back to a readable page: status recovers
    page.goto("https://chatgpt.com/c/healthy-2")
    page.wait_for_selector("#leanprompt-root", state="attached", timeout=15000)
    page.wait_for_timeout(10000)
    pop.reload()
    pop.wait_for_timeout(500)
    check("✓ working" in pop.locator("#sites").inner_text(), "status recovers when the page reads fine again")

    check(not errors, f"no page errors ({errors[:2]})")
    ctx.close()

print(f"\n{len(failures)} failure(s)")
sys.exit(1 if failures else 0)
