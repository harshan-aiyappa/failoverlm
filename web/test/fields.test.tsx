import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Pager } from "@/components/console/data-table";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { sloHint } from "@/app/(console)/overview-view";

// a11y-12: a field's hint and error reach the control through aria-describedby.
function Tenant() {
  const [value, setValue] = useState("");
  const bad = value !== "" && value !== value.toLowerCase();
  return (
    <Field>
      <FieldLabel htmlFor="t">Tenant</FieldLabel>
      <Input id="t" value={value} onChange={(event) => setValue(event.target.value)} />
      <FieldDescription>Who pays.</FieldDescription>
      {bad ? <FieldError>Lower-case only</FieldError> : null}
    </Field>
  );
}

describe("Field", () => {
  it("describes its control by the hint, then by the hint and the error while there is one", async () => {
    render(<Tenant />);
    const input = screen.getByLabelText("Tenant");
    expect(input).toHaveAccessibleDescription("Who pays.");
    await userEvent.type(input, "Acme");
    expect(input).toHaveAccessibleDescription("Who pays. Lower-case only");
    await userEvent.clear(input);
    await userEvent.type(input, "acme");
    expect(input).toHaveAccessibleDescription("Who pays.");
  });

  it("leaves a control outside any field alone", () => {
    render(<Input aria-label="Alone" />);
    expect(screen.getByLabelText("Alone")).not.toHaveAttribute("aria-describedby");
  });
});

describe("Pager", () => {
  // a11y-25: aria-disabled instead of disabled, so focus stays on the button at either end.
  it("keeps an unavailable button focusable, and does nothing when it's pressed", async () => {
    const onNext = vi.fn();
    render(<Pager page={2} pages={3} onPrevious={() => {}} onNext={onNext} canPrevious canNext={false} />);
    const next = screen.getByRole("button", { name: "Next page" });
    expect(next).toHaveAttribute("aria-disabled", "true");
    expect(next).not.toBeDisabled();
    await userEvent.click(next);
    expect(onNext).not.toHaveBeenCalled();
  });
});

describe("sloHint", () => {
  // ux-4, and F-28's review (UX-2): the 30-day window is named, and the share is explained by its counts.
  // The pass or fail is in the hero's chip now (a11y-16), so the hint doesn't say it a second time.
  // UX2-1 (second review): "SLO", not "target" (the console's word for a route's models), and the window is named.
  it("says what the share is made of and what it is judged against", () => {
    expect(sloHint(40 / 42, { good: 40, bad: 2, excluded: 17 }, "1h")).toBe(
      "40 of 42 judged requests went well in the last hour, and 17 requests were excluded. The SLO is 99.5% of judged requests over 30 days (docs/slo.md); this chip judges this window only.",
    );
    expect(sloHint(1, { good: 1, bad: 0, excluded: 0 }, "6h")).toBe("1 of 1 judged request went well in the last 6 hours. The SLO is 99.5% of judged requests over 30 days (docs/slo.md); this chip judges this window only.");
    expect(sloHint(0.98, undefined, "1h")).toBe("The SLO is 99.5% of judged requests over 30 days (docs/slo.md); this chip judges this window only.");
  });

  it("names the excluded requests when none were judged, and says when the share couldn't be read", () => {
    expect(sloHint(null, { good: 0, bad: 0, excluded: 1 }, "1h")).toBe("No good or bad requests in this window; 1 request was excluded.");
    expect(sloHint(null, undefined, "1h")).toBe("No good or bad requests in this window.");
    expect(sloHint(undefined, undefined, "1h")).toBe("Couldn't read the share that went well: its query failed (the notice above says why).");
  });
});
