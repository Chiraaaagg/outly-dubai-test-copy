import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CodeEntry, formatCountdown, type CodeEntryProps } from "../code-entry";

/**
 * CodeEntry (frontend review 140, Batch 2 B2-2; preview C10): a wrapper over
 * the Input OTP already imported with the OTP Verification Card. Pins the
 * labelled one-time-code input, the sent-to line, the announced error tied to
 * the input, the resend countdown then a 44px button, and slots without
 * `transition-all`.
 */

function render(over: Partial<CodeEntryProps> = {}): string {
  return renderToStaticMarkup(h(CodeEntry, { id: "code", value: "", sentTo: "+91 ••••• ••000", ...over }));
}

describe("CodeEntry", () => {
  it("labels one six-digit input that asks for a one-time code", () => {
    const html = render();
    expect(html).toMatch(/<label[^>]*for="code"[^>]*>6-digit code<\/label>/);
    expect(html).toMatch(/<input[^>]*id="code"/);
    expect(html).toMatch(/<input[^>]*autoComplete="one-time-code"/i);
    expect(html).toMatch(/<input[^>]*maxLength="6"/i);
    expect(html).toMatch(/<input[^>]*inputMode="numeric"/i);
    expect(html.match(/<input/g)).toHaveLength(1);
  });

  it("says where the code went", () => {
    expect(render()).toMatch(/We sent a 6-digit code to <b[^>]*>\+91 ••••• ••000<\/b>\./);
    expect(render({ sentTo: undefined })).not.toContain("We sent a 6-digit code");
    expect(render({ description: "Enter the code from your email." })).toContain("Enter the code from your email.");
  });

  it("announces an error and ties it to the input", () => {
    expect(render()).not.toContain('role="alert"');
    expect(render()).not.toMatch(/aria-invalid="/);
    const html = render({ error: "That code didn’t match. Check the latest code we sent and try again." });
    expect(html).toMatch(/<div role="alert"[^>]*id="code-error"[^>]*>.*That code didn’t match/s);
    expect(html).toMatch(/<input[^>]*aria-invalid="true"/);
    expect(html).toMatch(/<input[^>]*aria-describedby="code-error"/);
  });

  it("keeps a hidden sizer beside a caller-worded countdown so the next button does not move", () => {
    // Callers often word the label from their own state and ignore `time`;
    // the sizer copies the shown text in the browser, so it is empty here.
    const html = render({ resendIn: 24, resendWaitLabel: () => "Resend code in 24s", onChangeNumber: () => {} });
    expect(html).toContain("Resend code in 24s");
    expect(html).toMatch(/<span aria-hidden="true" class="invisible col-start-1 row-start-1"><\/span>/);
    expect(html.match(/Resend code in/g)).toHaveLength(1);
  });

  it("shows the countdown as text while waiting, then a 44px resend button", () => {
    const waiting = render({ resendIn: 24 });
    expect(waiting).toContain("Send a new code in 0:24");
    expect(waiting).not.toMatch(/<button[^>]*>Send a new code<\/button>/);
    const ready = render({ resendIn: 0 });
    expect(ready).toMatch(/<button type="button" class="[^"]*min-h-11[^"]*">Send a new code<\/button>/);
    expect(ready).not.toContain(" in 0:");
  });

  it("disables the resend button alone with resendDisabled, leaving the code input usable", () => {
    const html = render({ resendIn: 0, resendDisabled: true });
    expect(html).toMatch(/<button type="button" class="[^"]*min-h-11[^"]*" disabled="">Send a new code<\/button>/);
    expect(html).not.toMatch(/<input[^>]*disabled=""/);
    expect(render({ resendIn: 0 })).not.toMatch(/<button[^>]*disabled=""[^>]*>Send a new code/);
  });

  it("keeps the resend button open while the input is locked when resendDisabled is false", () => {
    const html = render({ resendIn: 0, disabled: true, resendDisabled: false });
    expect(html).toMatch(/<input[^>]*disabled=""/);
    expect(html).toMatch(/<button type="button" class="[^"]*min-h-11[^"]*">Send a new code<\/button>/);
  });

  it("without resendDisabled the button follows disabled, as before", () => {
    expect(render({ resendIn: 0, disabled: true })).toMatch(/<button[^>]*disabled=""[^>]*>Send a new code<\/button>/);
  });

  it("offers Change number only when the caller handles it", () => {
    expect(render()).not.toContain("Change number");
    expect(render({ onChangeNumber: () => {} })).toMatch(/<button type="button" class="[^"]*min-h-11[^"]*">Change number<\/button>/);
  });

  it("draws six slots in the display face, with no transition-all", () => {
    const html = render();
    const slots = html.match(/class="[^"]*text-\[22px\][^"]*"/g) ?? [];
    expect(slots).toHaveLength(6);
    for (const cls of slots) {
      expect(cls).not.toContain("transition-all");
      expect(cls).toContain("font-display");
      expect(cls).toContain("border-ink-300");
    }
    expect(html).not.toContain("transition-all");
    expect(html).not.toContain("dark:");
  });

  it("marks every slot when the code is wrong", () => {
    const slots = render({ error: "Wrong code." }).match(/class="[^"]*text-\[22px\][^"]*"/g) ?? [];
    expect(slots).toHaveLength(6);
    for (const cls of slots) expect(cls).toContain("border-danger");
  });
});

describe("formatCountdown", () => {
  it("formats m:ss as in the preview", () => {
    expect(formatCountdown(24)).toBe("0:24");
    expect(formatCountdown(65)).toBe("1:05");
    expect(formatCountdown(0)).toBe("0:00");
    expect(formatCountdown(-3)).toBe("0:00");
  });
});
