import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { TrailLayer } from "./TrailLayer";
import { FIELD_SIZE_INCHES } from "./geometry";

it("alternates white dashes over a continuous black trail", () => {
  const html = renderToStaticMarkup(<TrailLayer poses={[{ x: 0, y: 0, distance: FIELD_SIZE_INCHES / 4 }, { x: FIELD_SIZE_INCHES / 4, y: 0, distance: FIELD_SIZE_INCHES / 2 }]} viewport={{ width: 100, height: 100, padding: 0, border: 0 }} />);
  expect(html).toContain('stroke-dashoffset="9"');
  expect(html).toContain('stroke="#000000"');
  expect(html).toContain('stroke="#ffffff" stroke-dasharray="8 8"');
  expect(html.match(/points="50,50 75,50"/g)).toHaveLength(2);
});
