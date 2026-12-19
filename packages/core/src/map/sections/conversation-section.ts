// The conversation section (ADR-0032): the Screenplay's conversation, its ConversationData,
// SoundData (handed to the map's catalogs), ConversationStrings and voice files. Beside Kept terrain a
// conversation converted to the Screenplay (mission-conversation.ts) goes into the Kept catalogs by
// entry, over the Kept one under the Equivalence Check: what it no longer plays goes, and a Kept
// cutscene playing a converted line by its old recording is relinked.

import path from "node:path";

import type { CompileRecord } from "../../domain/compile-record.js";
import type { Derive } from "../../host/derive.js";
import { DEFAULT_VOICE_FORMAT, packageVoiceFiles, type VoiceFormat } from "../../host/voice-files.js";
import { type Script, scriptLines } from "../../script/name-script.js";
import { conversationDataXml, conversationStrings, soundDataXml, voiceAssetPath } from "../../script/write-conversation-data.js";
import { writeStringsFile } from "../../triggers/write-trigger-strings.js";
import { catalogEntries } from "../catalog-entries.js";
import { CUTSCENES_DIR, packageFilesBelow } from "../kept-package.js";
import { MapCatalogs } from "../map-catalogs.js";
import {
  CONVERSATION_DATA,
  conversationItemNames,
  conversationParts,
  keptTriggersName,
  keptVoiceFile,
  type MissionConversion,
  orphanedParts,
  ownSounds,
  relinkCutscene,
  SOUND_DATA,
  voicedHere,
  withoutEntries,
} from "../mission-conversation.js";
import type { PackageOperation, PackageView, SectionResult } from "../package-sections.js";

export type ConversationInput = {
  /** The Screenplay's parsed script, its voice files and their format; none when the package keeps its own conversation. */
  readonly script?: { readonly script: Script; readonly audioDir: string; readonly voiceFormat?: VoiceFormat };
  /** Beside Kept terrain, the conversion of the package's own conversation to the Screenplay. */
  readonly conversion?: MissionConversion;
  /** Whether the compile writes triggers, which play the conversation. */
  readonly writesTriggers: boolean;
  /** The cutscenes the compile writes, by name: a Kept one isn't among them. */
  readonly cutscenes: Readonly<Record<string, string>>;
  /** Encodes a .wav voice file to Ogg Vorbis. */
  readonly derive: Derive;
  readonly previousRecord?: CompileRecord;
};

const LOCALIZED = "enUS.SC2Data/LocalizedData";

export async function conversationSection(input: ConversationInput, pkg: PackageView): Promise<SectionResult> {
  const { script, conversion, previousRecord } = input;
  if (!script) return { operations: [] };
  const format = script.voiceFormat ?? DEFAULT_VOICE_FORMAT;
  // A converted conversation's parts, which its compile writes over their Kept originals under the Equivalence Check.
  const conversation = conversion ? conversationParts(script.script, conversion, pkg.root, format) : undefined;
  const operations: PackageOperation[] = [];
  const catalogs = new MapCatalogs();
  const warnings: string[] = [];
  if (!conversation) {
    catalogs.addCatalog(CONVERSATION_DATA, conversationDataXml(script.script), "the Screenplay's conversation");
    catalogs.addCatalog(SOUND_DATA, soundDataXml(script.script, format), "the Screenplay's conversation");
  } else {
    // What it no longer plays goes, so no junk stays: each Sound the package's conversation plays and
    // the Screenplay's doesn't, with its recording, and each dropped line's or scene's string. A Sound
    // a Kept trigger names stays, as it still plays there: one the compile wrote last time is written again.
    const current = catalogEntries((await pkg.text(CONVERSATION_DATA)) ?? "").find((entry) => entry.key === `CConversation:${script.script.conversationId}`);
    const orphans = current ? orphanedParts(current.text, script.script, conversion!) : { sounds: [], strings: [] };
    const named = await keptTriggersName(pkg.root, previousRecord);
    const sounds = orphans.sounds.filter((sound) => !named(sound));
    const stays = orphans.sounds.filter(named);
    // Every CSound the compile wrote last time and no longer writes that a Kept trigger names, this time's orphans and earlier ones alike.
    const writing = new Set(catalogEntries(conversation.soundData).map((entry) => entry.key));
    const carried = catalogEntries((await pkg.text(SOUND_DATA)) ?? "").filter(
      (entry) =>
        entry.className === "CSound" &&
        entry.id !== undefined &&
        !writing.has(entry.key) &&
        named(entry.id) &&
        (previousRecord?.entries ?? []).some((recorded) => recorded.kind === "catalog-entry" && recorded.file === SOUND_DATA && recorded.id === entry.key),
    );
    catalogs.addCatalog(CONVERSATION_DATA, conversation.conversationData, "the converted conversation");
    catalogs.addCatalog(SOUND_DATA, conversation.soundData, "the converted conversation");
    catalogs.addEntries(SOUND_DATA, carried.map((entry) => entry.text), "the converted conversation's Sounds a Kept trigger names");
    for (const sound of stays) warnings.push(`Kept the Sound ${sound}, which the conversation no longer plays, since a Kept trigger names it`);
    if (current) {
      if (sounds.length > 0) operations.push({ kind: "amend", file: SOUND_DATA, change: (text) => withoutEntries(text, new Set(sounds.map((sound) => `CSound:${sound}`))) });
      const recordings = sounds.flatMap((sound) => {
        const kept = keptVoiceFile(pkg.root, sound);
        return kept ? [kept.file] : [];
      });
      operations.push({
        kind: "remove-kept",
        removals: [...recordings.map((file) => ({ kind: "file" as const, path: file })), ...orphans.strings.map((key) => ({ kind: "string" as const, file: `${LOCALIZED}/ConversationStrings.txt`, key }))],
      });
      if (sounds.length > 0) warnings.push(`Removed ${sounds.length} Sound(s) the conversation no longer plays, with ${recordings.length} recording(s): ${sounds.join(", ")}`);
      if (orphans.strings.length > 0) warnings.push(`Removed the string(s) of ${orphans.strings.length} dropped line(s) or scene(s): ${orphans.strings.join(", ")}`);
    }
  }

  const voiceWarnings: string[] = [];
  if (input.writesTriggers || conversation) {
    operations.push({ kind: "write", file: `${LOCALIZED}/ConversationStrings.txt`, content: writeStringsFile(conversation ? conversation.strings : conversationStrings(script.script)), as: "strings" });
    // Voice files sit in the map folder by path, as in Editor-saved maps; they aren't a component.
    // Each is in the Mission's voice format: a .wav is encoded to .ogg for an "ogg" Mission (host/voice-files.ts).
    // A converted conversation's imported Sounds play their Kept recordings, already in the package.
    const lines = scriptLines(script.script).filter((line) => !conversion || voicedHere(conversion, line));
    const voices = await packageVoiceFiles(script.audioDir, lines.map((line) => line.soundId), format, input.derive);
    voiceWarnings.push(...voices.warnings);
    for (const line of lines) {
      const content = voices.files.get(line.soundId);
      if (content) operations.push({ kind: "write", file: voiceAssetPath(line, format).split(path.sep).join("/"), content });
    }
    if (voices.missing.length > 0) {
      // compileMission writes a placeholder for every line first, so only a direct caller (with its own audio folder) gets here.
      throw new Error(`${voices.missing.length} voice file(s) missing in ${script.audioDir} (e.g. ${voices.missing[0]}): put an .ogg or .wav per line there, or compile with compile_map or npm run compile-map, which write placeholders for missing lines`);
    }
  }

  // A Kept cutscene playing a converted line by the Kept recording of the words it had links the line's own Sound now.
  const relinks: string[] = [];
  if (conversation) {
    const sounds = ownSounds(script.script, conversion!);
    const compiledFiles = new Set((previousRecord?.entries ?? []).flatMap((entry) => (entry.kind === "file" ? [entry.path] : [])));
    for (const name of await packageFilesBelow(path.join(pkg.root, CUTSCENES_DIR), ".SC2Cutscene")) {
      const file = `${CUTSCENES_DIR}/${name}`;
      if (compiledFiles.has(file) || input.cutscenes[name.replace(/\.SC2Cutscene$/i, "")] !== undefined) continue;
      const { relinked } = relinkCutscene((await pkg.text(file))!, script.script.conversationId, sounds);
      if (relinked.length === 0) continue;
      operations.push({ kind: "amend-kept", file, change: (text) => relinkCutscene(text, script.script.conversationId, sounds).text });
      relinks.push(`Relinked the Kept cutscene ${file}: ${relinked.map((relink) => `${relink.line} ${relink.from} → ${relink.to}`).join(", ")}, since those lines' words changed`);
    }
  }

  return {
    operations,
    catalogs,
    converts: conversation ? conversationItemNames(conversation) : [],
    warnings: [...voiceWarnings, ...warnings, ...relinks],
    components: conversation ? [{ type: "text", path: "GameText", locale: "enUS" }] : [],
  };
}
