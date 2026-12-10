import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CountryFlag } from "./country-flag";

describe("CountryFlag", () => {
  it("renders circular SVG flags for recognized country codes with case/whitespace normalization", () => {
    const usMarkup = renderToStaticMarkup(
      createElement(CountryFlag, { countryCode: " us ", size: 18 }),
    );
    expect(usMarkup).toContain('viewBox="0 0 512 512"');
    expect(usMarkup).toContain('width="18"');
    expect(usMarkup).toContain('height="18"');
    expect(usMarkup).toContain('aria-hidden="true"');
    expect(usMarkup).not.toContain('role="img"');

    const hkMarkup = renderToStaticMarkup(
      createElement(CountryFlag, { countryCode: "HK" }),
    );
    expect(hkMarkup).toContain('viewBox="0 0 512 512"');
    expect(hkMarkup).toContain("cf-hk-a");
  });

  it("maps UK alias to GB flag", () => {
    const ukMarkup = renderToStaticMarkup(
      createElement(CountryFlag, { countryCode: "uk" }),
    );
    const gbMarkup = renderToStaticMarkup(
      createElement(CountryFlag, { countryCode: "GB" }),
    );
    expect(ukMarkup).toBe(gbMarkup);
  });

  it("exposes accessible img semantics when decorative is false", () => {
    const markup = renderToStaticMarkup(
      createElement(CountryFlag, {
        countryCode: "JP",
        decorative: false,
        title: "Japan",
      }),
    );
    expect(markup).toContain('role="img"');
    expect(markup).toContain('aria-label="Japan"');
    expect(markup).not.toContain('aria-hidden="true"');
  });

  it("falls back to Globe icon for unknown or empty codes", () => {
    const unknownMarkup = renderToStaticMarkup(
      createElement(CountryFlag, { countryCode: "ZZ", size: 18 }),
    );
    expect(unknownMarkup).toContain('viewBox="0 0 24 24"');
    expect(unknownMarkup).toContain('aria-hidden="true"');

    const emptyMarkup = renderToStaticMarkup(
      createElement(CountryFlag, { countryCode: "", decorative: false }),
    );
    expect(emptyMarkup).toContain('viewBox="0 0 24 24"');
    expect(emptyMarkup).toContain('role="img"');
    expect(emptyMarkup).toContain('aria-label="Region"');
  });
});
