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
  // a11y-16 and ux-4: the tile's pass or fail is in words, and the 30-day window is named.
  it("says whether the window meets the SLO, and over what the SLO is judged", () => {
    expect(sloHint(0.999)).toBe("Meets the 99.5% SLO in this window. The SLO is judged over 30 days (docs/slo.md).");
    expect(sloHint(0.98)).toBe("Below the 99.5% SLO in this window. The SLO is judged over 30 days (docs/slo.md).");
    expect(sloHint(null)).toBe("No good or bad requests in this window.");
  });
});
