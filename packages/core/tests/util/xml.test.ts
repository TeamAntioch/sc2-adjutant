// The canonical XML form the Equivalence Check compares, on synthetic XML, and the well-formedness
// check a compile runs on the Objects and Regions it writes.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { canonicalXml, xmlWellFormedError } from "../../src/util/xml.js";

describe("canonicalXml", () => {
  it("reads a decimal as its value, and keeps an id's digits", () => {
    expect(canonicalXml(`<LifeMax value="400.000000"/>`)).toBe(canonicalXml(`<LifeMax value="400"/>`));
    expect(canonicalXml(`<Item Id="00000001"/>`)).not.toBe(canonicalXml(`<Item Id="1"/>`));
  });

  it("reads a vector of numbers number by number", () => {
    expect(canonicalXml(`<Scale value="1.000000,1.000000,1.000000"/>`)).toBe(canonicalXml(`<Scale value="1,1,1"/>`));
    expect(canonicalXml(`<Position value="12.500000,-3.250000"/>`)).toBe(canonicalXml(`<Position value="12.5,-3.25"/>`));
    expect(canonicalXml(`<Scale value="1,1,1"/>`)).not.toBe(canonicalXml(`<Scale value="1,1,2"/>`));
    // Text with commas is text.
    expect(canonicalXml(`<Name value="Gull, 1.50"/>`)).not.toBe(canonicalXml(`<Name value="Gull, 1.5"/>`));
  });
});

describe("xmlWellFormedError", () => {
  it("passes well-formed XML, with entities, comments and a declaration", () => {
    expect(xmlWellFormedError(`<?xml version="1.0" encoding="utf-8"?>\n<!-- note -->\n<A x="&quot;1&quot; &amp; 'b'" y='2'><B/>a &lt; b &#39;<C></C></A>\n`)).toBeUndefined();
  });

  it("names an attribute value holding an unescaped double quote, as an unescaped Anchor name wrote", () => {
    expect(xmlWellFormedError(`<P>\n  <ObjectPoint Id="1" Name="at "Drop 'em"" Color="0,0,0,0"/>\n</P>`)).toMatch(/^line 2: <ObjectPoint>'s attributes don't parse/);
  });

  it("names a bare & or < in a value or text, unbalanced tags, a repeated attribute and a second root", () => {
    expect(xmlWellFormedError(`<A x="a & b"/>`)).toBe("line 1: <A>'s x holds a bare < or &");
    expect(xmlWellFormedError(`<A x="a < b"/>`)).toBe("line 1: <A>'s x holds a bare < or &");
    expect(xmlWellFormedError(`<A>a & b</A>`)).toBe("line 1: a bare & in text");
    expect(xmlWellFormedError(`<A><B></A>`)).toBe("line 1: </A> closes <B> (line 1)");
    expect(xmlWellFormedError(`<A>`)).toBe("<A> (line 1) is never closed");
    expect(xmlWellFormedError(`<A x="1" x="2"/>`)).toBe("line 1: <A> names x twice");
    expect(xmlWellFormedError(`<A/><B/>`)).toBe("line 1: a second root element <B>");
    expect(xmlWellFormedError(``)).toBe("no root element");
  });

  it("passes every Objects and Regions file the Editor saved in the fixtures", async () => {
    const fixtures = fileURLToPath(new URL("../fixtures/", import.meta.url));
    const files = (await readdir(fixtures, { recursive: true })).filter((file) => ["Objects", "Regions"].includes(path.basename(file)));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) expect([file, xmlWellFormedError(await readFile(path.join(fixtures, file), "utf8"))]).toEqual([file, undefined]);
  });
});
