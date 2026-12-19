// A package's Triggers and MapScript.galaxy read into elements (trigger-elements.ts,
// map-script-elements.ts, ADR-0032) and written back unchanged are byte for byte what the Editor
// saved: every Editor-saved file in the fixtures.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { MapScriptElements } from "../../src/triggers/map-script-elements.js";
import { mapElements } from "../../src/mods/library-xml.js";
import { TriggerElements } from "../../src/triggers/trigger-elements.js";
import { readTriggersFile } from "../../src/triggers/triggers-file.js";

const FIXTURES = path.join(import.meta.dirname, "..", "fixtures");
const files = (await readdir(FIXTURES, { recursive: true })).map((file) => path.join(FIXTURES, file));
const triggers = files.filter((file) => path.basename(file) === "Triggers");
const scripts = files.filter((file) => path.basename(file) === "MapScript.galaxy");

describe("a Triggers file read into elements", () => {
  it.each(triggers.map((file) => [path.relative(FIXTURES, file), file]))("%s is written back byte for byte", async (_, file) => {
    const text = await readFile(file, "utf8");
    const elements = TriggerElements.parse(text);
    expect(elements.write()).toBe(text);
    expect(elements.nodes.some((node) => node.kind === "element")).toBe(/<Element /.test(text));
  });

  it.each(triggers.map((file) => [path.relative(FIXTURES, file), file]))("%s's elements read into tags are the file's, where the file has them", async (_, file) => {
    const text = await readFile(file, "utf8");
    const elements = TriggerElements.parse(text);
    expect(elements.file()).toEqual(readTriggersFile(text));
    expect(elements.xmlElements()).toEqual(mapElements(text));
  });

  it("edits an element in its place, takes one out and puts one after another, every other line as it was", () => {
    const text = ['<?xml version="1.0" encoding="utf-8"?>', "<TriggerData>", "    <Root>", "    </Root>", '    <Element Type="Trigger" Id="00000001">', "        <Action/>", "    </Element>", '    <Element Type="FunctionCall" Id="00000002">', "    </Element>", "</TriggerData>", ""].join("\r\n");
    const elements = TriggerElements.parse(text);
    const file = elements.file();
    const trigger = file.elements.get("Trigger/00000001")!;
    const call = file.elements.get("FunctionCall/00000002")!;
    const added = '    <Element Type="Comment" Id="00000003">\r\n    </Element>\r\n';

    const edited = elements.edited(new Map([[trigger, '    <Element Type="Trigger" Id="00000001">\r\n    </Element>\r\n'], [call, undefined]]), new Map([[trigger, added]]));

    expect(edited.write()).toBe(['<?xml version="1.0" encoding="utf-8"?>', "<TriggerData>", "    <Root>", "    </Root>", '    <Element Type="Trigger" Id="00000001">', "    </Element>", '    <Element Type="Comment" Id="00000003">', "    </Element>", "</TriggerData>", ""].join("\r\n"));
    expect([...edited.file().elements.keys()]).toEqual(["Trigger/00000001", "Comment/00000003"]);
  });

  it("reads and edits an element whose opening tag the splice doesn't read, as readTriggersFile does", () => {
    const text = ['<?xml version="1.0" encoding="utf-8"?>', "<TriggerData>", "    <Root>", "    </Root>", '    <Element Type="Param" Id="0000ABCD" />', '    <Element Type="Trigger" Id="00000001" Extra="x">', "    </Element>", "</TriggerData>", ""].join("\r\n");
    const elements = TriggerElements.parse(text);
    const file = elements.file();
    expect(file.ids).toEqual(new Set(["0000ABCD", "00000001"]));

    const edited = elements.edited(new Map([[file.elements.get("Param/0000ABCD")!, undefined]]));

    expect(edited.write()).toBe(text.replace('    <Element Type="Param" Id="0000ABCD" />\r\n', ""));
    expect([...edited.file().elements.keys()]).toEqual(["Trigger/00000001"]);
  });

  it("knows a mod library's elements apart from the map's own", () => {
    const text = ['<?xml version="1.0" encoding="utf-8"?>', "<TriggerData>", "    <Root>", '        <Item Type="Trigger" Id="00000001"/>', "    </Root>", '    <Library Id="Abcd">', "        <Root>", '            <Item Type="Trigger" Library="Abcd" Id="00000002"/>', "        </Root>", '        <Element Type="Trigger" Id="00000002">', "        </Element>", "    </Library>", '    <Element Type="Trigger" Id="00000001">', "    </Element>", "</TriggerData>", ""].join("\r\n");
    const elements = TriggerElements.parse(text);

    expect([...elements.items().keys()]).toEqual(["Trigger/00000001"]);
    expect([...elements.items({ library: "Abcd" }).keys()]).toEqual(["Trigger/00000002"]);
  });
});

describe("a MapScript.galaxy read into sections", () => {
  it.each(scripts.map((file) => [path.relative(FIXTURES, file), file]))("%s is written back byte for byte", async (_, file) => {
    const text = await readFile(file, "utf8");
    expect(MapScriptElements.parse(text).write()).toBe(text);
  });
});
