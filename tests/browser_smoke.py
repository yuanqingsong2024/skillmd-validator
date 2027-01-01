"""Exercise the two static validators in real Chromium, without external requests."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
VALID = b"---\nname: sample-skill\ndescription: Use when documenting tables.\n---\n# Example\nDescribe a table."
INVALID = '---\nname: sample-skill\ndescription: "  "\ncompatibility: ""\n---\n# Example\nDescribe a table.'


def main():
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=str(ROOT)))
    Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_port}"
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()
            context = browser.new_context(viewport={"width": 390, "height": 844}, service_workers="block")

            # Block analytics, paid product links, and every other non-local request.
            def local_only(route):
                if route.request.url.startswith(base + "/"):
                    route.continue_()
                else:
                    route.abort()

            context.route("**/*", local_only)
            page = context.new_page()
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.goto(base + "/index.html")
            initial = page.evaluate("JSON.stringify(window.dataLayer || [])")
            page.locator("#load-valid").click()
            assert "0 errors" in page.locator("#report").inner_text()
            assert "metadata size ≈" in page.locator("#report .counts").inner_text()
            estimate = page.locator("#report").inner_text()
            assert "not actual session usage, quota or billing" in estimate
            assert "Codex CLI 0.176.0+" in estimate
            assert page.locator("#report .badge-box").count() == 1
            link = page.locator('#report a[href*="skill-md-security-auditor"]')
            assert link.count() == 1
            paid_url = link.get_attribute("href")
            assert paid_url == "https://skillhq.dev/skills/yuanqingsong/skill-md-security-auditor"
            page.locator("#skill-input").fill(INVALID)
            page.locator("#folder-input").fill("sample-skill")
            page.locator("#validate-btn").click()
            report = page.locator("#report").inner_text()
            assert "2 errors" in report
            assert "Missing required field: description" in report
            assert "compatibility field is empty" in report
            assert page.locator("#report .badge-box").count() == 0
            assert link.get_attribute("href") == paid_url
            page.locator("#file-input").set_input_files({"name": "SKILL.md", "mimeType": "text/markdown", "buffer": VALID})
            page.wait_for_function("document.querySelector('#skill-input').value.includes('Use when documenting tables.')")
            assert "0 errors" in page.locator("#report").inner_text()
            assert page.evaluate("JSON.stringify(window.dataLayer || [])") == initial

            faq = page.locator("details").filter(has_text="What does the token estimate mean?")
            faq.locator("summary").click()
            answer = faq.locator("p").inner_text()
            faq_json = page.evaluate("""() => JSON.parse(document.querySelector('script[type="application/ld+json"]').textContent)['@graph'].find(x => x['@type'] === 'FAQPage').mainEntity.find(x => x.name === 'What does the token estimate mean?').acceptedAnswer.text""")
            assert answer == faq_json
            assert "not measure actual context use" in answer
            assert "omit descriptions from the initial list by default" in answer

            for guide in ["how-to-write-a-skill-md.html", "skill-md-error-checklist.html"]:
                page.goto(base + "/" + guide)
                assert page.locator('a[href="https://learn.chatgpt.com/docs/build-skills#skill-descriptions-in-codex-cli"]').count() == 1
                assert "Codex CLI 0.176.0+" in page.locator("main").inner_text()

            page.goto(base + "/agents-md-validator.html")
            initial_agents = page.evaluate("JSON.stringify(window.dataLayer || [])")
            page.locator("#agents-load-clean").click()
            assert "No known risk patterns found" in page.locator("#agents-report").inner_text()
            page.locator("#agents-input").fill("# Project\n\nConventions.")
            assert "No exact commands found" in page.locator("#agents-report").inner_text()
            assert page.evaluate("JSON.stringify(window.dataLayer || [])") == initial_agents
            assert not errors, errors
            browser.close()
    finally:
        server.shutdown()
        server.server_close()
    print("PASS: local SKILL.md and AGENTS.md browser smoke tests; external requests blocked")


if __name__ == "__main__":
    main()
