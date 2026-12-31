// editor.captureTour and screen.capture on the Mac: camera-tour captures driven through the Galaxy
// Editor, as the Exemplar and cinematic-set captures were with their shell scripts. Opens the
// capture map with the Editor at `editorPath`, clicks File > Test Document, screenshots the game
// window each time the map announces a new stop in its bank, then quits the game and closes the map
// without saving. Only documents under <cacheDir>/capture/maps/ are ever closed or discarded.
//
// Mac facts it relies on (docs/reference/game-testing.md has more):
// - Test Document is pressed on the Terrain window's toolbar, which works in the background. The
//   menus don't: the Editor has to come forward for a moment, for File > Close and when the press
//   didn't start the game. macOS refuses that while someone is using another app. Then this posts
//   a notification and, for up to 15 minutes, tries again every 30 seconds (it gets through once
//   they pause) while waiting for their click.
// - The Editor comes forward by itself as it opens a map, and the game several times as it loads;
//   focus.ts gives the front back to the author's app.
// - With the Editor's Test Document window mode set to Windowed, the game can sit behind other
//   windows (`screencapture -l` reads a covered window), but not minimized; a locked or sleeping
//   screen hides every window from Accessibility, so the display is kept awake, and a capture whose
//   screen locks or goes off before its game has started ends there (screen.ts).
// - The game saves banks to ~/Library/Application Support/Blizzard/StarCraft II/Banks/.
// - Save prompts are sometimes invisible to Accessibility; they are read and answered by OCR.
// - A loading screen may wait for Space; pressing it takes focus, so only after a long wait.
// Needs Accessibility and Screen Recording for the app that runs it.

import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { CAPTURE_MAPS_FOLDER, type CaptureTourRequest, type CaptureTourResult, type GameProcess, type HostContext, ownedGame, quitForeignGames, quitOwnedGame, refuseForeignGame, type TourWorld, VIDEO_STOPS_FILE, watchTour } from "@team-antioch/sc2-adjutant/plugin-sdk";

import { FOCUS_GUARD_SWIFT, type FocusGuard, returningFocus, startFocusGuard } from "./focus.ts";
import { askedToSignIn, macSystem } from "./games.ts";
import { refuseLockedScreen, whileScreenOn } from "./screen.ts";

const run = promisify(execFile);
const sleep = (seconds: number) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

const EDITOR = "StarCraft II Editor";
/**
 * What a window title holds for this capture copy: its file name after a slash. Not its folder: the
 * Editor shortens a long title's path ("[/.../maps/<name>]"), and with a long enough name even
 * "capture/" goes. The name is enough, since each copy's name ends in its job id.
 */
export const captureFragment = (mapPath: string): string => `/${path.basename(mapPath)}`;

/** A copy the Editor Broker named: `<map> <label>-<job id>.SC2Map`, the id base-36 milliseconds and a count. */
const BROKER_COPY_NAME = / [^/]*-[0-9a-z]{9,}\.SC2Map$/i;

/** The .SC2Map file names in the Editor's window titles, whatever of their path the title shows. */
export const titledMapNames = (titles: string): string[] =>
  [...titles.matchAll(/\/([^/\t\n]+?\.SC2Map)/gi)].map((match) => match[1]!);
const BANKS = path.join(os.homedir(), "Library/Application Support/Blizzard/StarCraft II/Banks");

/** Where the game writes its logs (`game.logsFolder`), as it runs. */
export const GAME_LOGS = path.join(os.homedir(), "Library/Application Support/Blizzard/StarCraft II/GameLogs");

/**
 * Whether a game started since `since` (ms) has loaded its map: the game creates its Text log
 * (`<time> Text.txt`) as the map starts, 27 s after the game does in the median tour and 75 s in
 * the slowest, whether or not the map's script compiled: 696 of 697 tours checked had one
 * (2026-12-29), all 678 that reached a stop among them. The names start with the time, so the last
 * is the newest.
 */
export async function mapLoadedSince(since: number, folder = GAME_LOGS): Promise<boolean> {
  const newest = (await readdir(folder).catch(() => [])).filter((name) => name.endsWith(" Text.txt")).sort().at(-1);
  if (newest === undefined) return false;
  const made = await stat(path.join(folder, newest)).catch(() => undefined);
  return made !== undefined && made.birthtimeMs >= since;
}

/** Every window of the processes whose owner name contains argv[0]: owner, layer, id, size, title, tab-separated. */
const WINDOW_LIST = `
ObjC.import('CoreGraphics');
ObjC.import('Foundation');
function run(argv) {
  const arr = ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionAll, 0));
  const out = [];
  for (let i = 0; i < arr.count; i++) {
    const w = ObjC.deepUnwrap(arr.objectAtIndex(i));
    if ((w.kCGWindowOwnerName || '').includes(argv[0]))
      out.push(\`\${w.kCGWindowOwnerName}\\tL\${w.kCGWindowLayer}\\t\${w.kCGWindowNumber}\\t\${w.kCGWindowBounds.Width}x\${w.kCGWindowBounds.Height}\\t\${w.kCGWindowName || ''}\`);
  }
  return out.join('\\n');
}`;

/** The Editor's window titles as Accessibility sees them, one per line. */
const AX_WINDOWS = `
tell application "System Events"
  if not (exists process "${EDITOR}") then return ""
  tell process "${EDITOR}"
    set out to ""
    repeat with w in windows
      try
        set out to out & (name of w) & linefeed
      end try
    end repeat
    return out
  end tell
end tell`;

/**
 * Makes the document whose window titles contain argv[1] the Editor's active one, then clicks
 * argv[2] > argv[3], trying for argv[4] seconds. Menu commands act on the active document and work
 * from any Editor window showing it; Test Document does nothing while an Activity window is open.
 * Prefers a window that isn't minimized, and restores a minimized one only when it's the only choice.
 * Never acts on another document. The window is kept by name (`contents of`): kept as "item 2 of
 * windows", it was another window once restoring it had changed the order.
 */
/** How often a capture tries again to bring the Editor forward while waiting for the author. */
const RAISE_RETRY_MS = 30_000;

/** Prints "granted" or "denied": whether this process may read other apps' windows (Screen Recording). */
const SCREEN_ACCESS_SWIFT = `import CoreGraphics
print(CGPreflightScreenCaptureAccess() ? "granted" : "denied")
`;

const MENU_CLICK = `
on run argv
  set fragment to item 1 of argv
  set m to item 2 of argv
  set i to item 3 of argv
  set tries to (item 4 of argv) as integer
  tell application "System Events" to tell process "${EDITOR}"
    repeat tries times
      set loading to false
      set target to missing value
      set fallback to missing value
      repeat with w in windows
        try
          set n to name of w
          if n starts with "Activity - " then set loading to true
          if n contains fragment then
            if value of attribute "AXMinimized" of w is false then
              set target to contents of w
            else
              set fallback to contents of w
            end if
          end if
        end try
      end repeat
      if not loading and (target is not missing value or fallback is not missing value) then
        if target is missing value then
          set target to fallback
          set value of attribute "AXMinimized" of target to false
          delay 1
        end if
        perform action "AXRaise" of target
        set value of attribute "AXFrontmost" to true
        -- In the background the Editor's menu bar has no File menu, so its menu shows it is ready.
        repeat 10 times
          delay 0.2
          if (exists menu bar item m of menu bar 1) and (name of window 1) contains fragment then
            click menu item i of menu 1 of menu bar item m of menu bar 1
            return "clicked"
          end if
        end repeat
      end if
      delay 1
    end repeat
  end tell
  error "could not make the capture copy active (still loading, or no window shows it)"
end run`;

/**
 * Presses Test Document on the toolbar of the Terrain window whose title contains argv[1], trying
 * for argv[2] seconds while the map loads. A press through Accessibility needs neither the Editor in
 * front nor the window restored, unlike the menu bar, which only the frontmost app has.
 */
const PRESS_TEST = `
on run argv
  set fragment to item 1 of argv
  tell application "System Events" to tell process "${EDITOR}"
    repeat ((item 2 of argv) as integer) times
      set loading to false
      set target to missing value
      repeat with w in windows
        try
          set n to name of w
          if n starts with "Activity - " then set loading to true
          if n starts with "Terrain - " and n contains fragment then set target to contents of w
        end try
      end repeat
      if not loading and target is not missing value then
        repeat with b in buttons of toolbar 1 of target
          if description of b starts with "Test Document" then
            -- An answer that comes late or as an error can still be a press the Editor took.
            try
              click b
            end try
            return "pressed"
          end if
        end repeat
      end if
      delay 1
    end repeat
  end tell
  error "no Terrain window for the capture copy has a Test Document button"
end run`;

/** Dismisses script-error and OK dialogs; says whether a window still shows a capture copy. */
const CLOSE_PREPARE = `
on run argv
  set fragment to item 1 of argv
  tell application "System Events" to tell process "${EDITOR}"
    try
      click button 1 of window "Script Compile Errors"
    end try
    repeat with w in windows
      try
        if exists button "OK" of w then click button "OK" of w
      end try
    end repeat
    repeat with w in windows
      try
        if (name of w) contains fragment then return "open"
      end try
    end repeat
  end tell
  return "nothing to close"
end run`;

/** Answers a save prompt: Don't Save for a capture copy, Cancel for any other document. */
const ANSWER_SAVE = `
on run argv
  set fragment to item 1 of argv
  tell application "System Events" to tell process "${EDITOR}"
    repeat with w in windows
      try
        set txt to (value of every static text of w) as text
        if txt contains "Save changes" then
          repeat with b in buttons of w
            if txt contains fragment and name of b starts with "Don" then
              click b
              return "discarded"
            else if txt does not contain fragment and name of b is "Cancel" then
              click b
              return "REFUSED: prompt was for another document"
            end if
          end repeat
        end if
      end try
    end repeat
  end tell
  return "closed"
end run`;

/** "minimized" when the Editor has a Terrain window and none that isn't minimized: the author put it away. */
const TERRAIN_STATE = `
tell application "System Events" to tell process "${EDITOR}"
  set found to "none"
  repeat with w in windows
    try
      if (name of w) starts with "Terrain - " then
        if value of attribute "AXMinimized" of w is false then return "shown"
        set found to "minimized"
      end if
    end try
  end repeat
  return found
end tell`;

const MINIMIZE_TERRAIN = `
tell application "System Events" to tell process "${EDITOR}"
  repeat with w in windows
    try
      if (name of w) starts with "Terrain - " then set value of attribute "AXMinimized" of w to true
    end try
  end repeat
end tell`;

/**
 * The game window's size while recording, in points: 1280 wide, with a 16:9 picture under a 28-point
 * title bar. Window capture gets no frames while the game window fills the display: macOS then
 * hands it to the display without compositing it (2026-11-23: 27 s of nothing at 1728x1084, then
 * steady frames from just after it was resized, with no gaps).
 */
export const RECORD_WINDOW = { width: 1280, height: 748 } as const;

/**
 * The game window's size for still frames, in points: a 1600×900 picture under the title bar, so a
 * 1600-wide frame is shrunk from the window rather than enlarged. Without it the window keeps
 * whatever size it last had: a recording's 1280×748 left frames of close ground blurry
 * (2026-11-27). It stays smaller than the display, which window capture needs, and fits both a
 * 1728×1117 Retina display and a 1920×1080 one.
 */
export const STILL_WINDOW = { width: 1600, height: 928 } as const;

/** How many times, a second apart, a still capture tries to resize the game window before shooting at whatever size it has. */
const STILL_RESIZE_TRIES = 30;

/** How long a Test Document pressed in the background may take to start the game before the menu is used, in seconds. */
const PRESS_SECONDS = 30;

/** How long the front is guarded at most, in seconds: more than every wait from the map's opening to the game's start adds up to. */
const GUARD_LIFE_SECONDS = 2400;

/**
 * How long the Editor may keep the front to close a map, in seconds, when File > Close hasn't
 * returned by then: a big map takes seconds to close. At 2 s the front went back before the click,
 * which then did nothing, in every capture whose window had to be restored first (2026-12-27).
 */
const CLOSE_HOLD_SECONDS = 5;

/** How long after it starts the game is kept from holding the front, in seconds: it comes forward several times while it loads. */
const GUARD_SECONDS = 45;

/** How many times a recorder that exits before its first frame is started again in one tour. */
const RECORD_TRIES = 3;

/** resize-game <width> <height>: resizes the game's window; prints its size afterwards, "w, h", or nothing while the game doesn't answer (it doesn't while loading). */
const RESIZE_GAME = `on run argv
  tell application "System Events" to tell process "SC2"
    if (count of windows) is 0 then return ""
    set size of window 1 to {(item 1 of argv) as integer, (item 2 of argv) as integer}
    delay 0.3
    set {w, h} to size of window 1
    return (w as text) & ", " & (h as text)
  end tell
end run`;

/** Brings the game forward and presses Space, only if it did come forward: the key goes to whatever is in front. */
const PRESS_SPACE = `
tell application "System Events"
  set frontmost of process "SC2" to true
  delay 0.3
  if frontmost of process "SC2" then key code 49
end tell`;

/**
 * dialog <owner> <must-contain> <button-text>: finds an untitled dialog window of <owner>, reads it
 * by OCR, and clicks <button-text> only if its text contains <must-contain>.
 */
const DIALOG_SWIFT = `import CoreGraphics
import Foundation
import ImageIO
import Vision

let args = CommandLine.arguments
let owner = args[1], mustContain = args[2], buttonText = args[3]
let infos = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as! [[String: Any]]
for info in infos {
  guard (info[kCGWindowOwnerName as String] as? String) == owner,
        ((info[kCGWindowName as String] as? String) ?? "").isEmpty,
        let id = info[kCGWindowNumber as String] as? CGWindowID,
        let b = info[kCGWindowBounds as String] as? [String: CGFloat],
        let w = b["Width"], let h = b["Height"], w > 150, h > 150, w < 900, h < 900
  else { continue }
  let path = NSTemporaryDirectory() + "dialog-\\(id).png"
  let cap = Process()
  cap.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
  cap.arguments = ["-x", "-o", "-l", "\\(id)", path]
  try? cap.run(); cap.waitUntilExit()
  guard let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
        let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else { continue }
  let req = VNRecognizeTextRequest()
  req.recognitionLevel = .accurate
  try? VNImageRequestHandler(cgImage: img, options: [:]).perform([req])
  let obs = req.results ?? []
  let text = obs.compactMap { $0.topCandidates(1).first?.string }.joined(separator: " ")
  let flat = text.replacingOccurrences(of: " ", with: "")
  guard flat.contains(mustContain.replacingOccurrences(of: " ", with: "")) else {
    print("SKIP window \\(id): \\(text)"); continue
  }
  guard let btn = obs.first(where: { ($0.topCandidates(1).first?.string ?? "").replacingOccurrences(of: "\\u{2019}", with: "'") == buttonText }) else {
    print("NO BUTTON in \\(id): \\(text)"); continue
  }
  // Vision boxes are normalised with a bottom-left origin.
  let p = CGPoint(x: b["X"]! + btn.boundingBox.midX * w, y: b["Y"]! + (1 - btn.boundingBox.midY) * h)
  let source = CGEventSource(stateID: .hidSystemState)
  let pointer = CGEvent(source: nil)?.location
  for t in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
    let e = CGEvent(mouseEventSource: source, mouseType: t, mouseCursorPosition: p, mouseButton: .left)
    e?.setIntegerValueField(.mouseEventClickState, value: 1)
    e?.post(tap: .cghidEventTap)
    usleep(150_000)
  }
  if let pointer { CGWarpMouseCursorPosition(pointer) }
  print("CLICKED \\(buttonText) in \\(id)")
  exit(0)
}
print("NONE")
`;

/** crop <in.jpg> <out.jpg> <quality>: cuts whatever sits above a 16:9 picture (the window's title bar). sips's --cropOffset is ignored on this macOS. */
const CROP_SWIFT = `import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

let args = CommandLine.arguments
guard args.count == 5,
  let quality = Double(args[3]),
  let width = Int(args[4]),
  let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: args[1]) as CFURL, nil),
  let image = CGImageSourceCreateImageAtIndex(source, 0, nil),
  let cropped = image.cropping(to: CGRect(x: 0, y: max(0, image.height - image.width * 9 / 16), width: image.width, height: min(image.height, image.width * 9 / 16))),
  let destination = CGImageDestinationCreateWithURL(URL(fileURLWithPath: args[2]) as CFURL, UTType.jpeg.identifier as CFString, 1, nil)
else {
  FileHandle.standardError.write("usage: crop <in.png> <out.jpg> <quality 0-1> <max width>\\n".data(using: .utf8)!)
  exit(2)
}
// Scaled so neither side is over <max width>, as sips -Z did; never enlarged.
let scale = min(1.0, Double(width) / Double(max(cropped.width, cropped.height)))
let outWidth = max(1, Int((Double(cropped.width) * scale).rounded()))
let outHeight = max(1, Int((Double(cropped.height) * scale).rounded()))
guard let context = CGContext(data: nil, width: outWidth, height: outHeight, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { exit(1) }
context.interpolationQuality = .high
context.draw(cropped, in: CGRect(x: 0, y: 0, width: outWidth, height: outHeight))
guard let scaled = context.makeImage() else { exit(1) }
CGImageDestinationAddImage(destination, scaled, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
exit(CGImageDestinationFinalize(destination) ? 0 : 1)
`;

/**
 * record <window-id> <out.mp4> <width> <fps> <quality> [audio]: records one window as HEVC at <quality>
 * (AVVideoQualityKey, 0-1), the 16:9 picture under its title bar, scaled to <width>. A covered window records; a minimized one doesn't. Frames come only
 * when the window changes, so a still scene costs next to nothing. With "audio", it records the
 * sound of the window's application too (ScreenCaptureKit's capturesAudio, which the window filter
 * limits to that application), as an AAC track, 48 kHz stereo at 128 kbit/s, on the frames' clock:
 * sound before the first frame is dropped, so both start at time 0. Prints "started <unix seconds>"
 * at the first frame, which is the video's time 0; stops, finishing the file, when stdin closes
 * (so a caller that dies doesn't leave it recording) or on SIGINT/SIGTERM.
 */
const RECORD_SWIFT = `import AppKit
import AVFoundation
import CoreMedia
import Foundation
import ScreenCaptureKit

_ = NSApplication.shared // a command-line tool needs the window server connection ScreenCaptureKit uses
let args = CommandLine.arguments
guard args.count == 6 || (args.count == 7 && args[6] == "audio"), let windowID = UInt32(args[1]), let width = Int(args[3]), let fps = Int32(args[4]), let quality = Double(args[5]), quality > 0, quality <= 1 else {
  FileHandle.standardError.write("usage: record <window-id> <out.mp4> <width> <fps> <quality 0-1> [audio]\\n".data(using: .utf8)!)
  exit(2)
}
let withAudio = args.count == 7
let outURL = URL(fileURLWithPath: args[2])
try? FileManager.default.removeItem(at: outURL)

final class Recorder: NSObject, SCStreamOutput, SCStreamDelegate {
  let queue = DispatchQueue(label: "record")
  var writer: AVAssetWriter?
  var input: AVAssetWriterInput?
  var audioInput: AVAssetWriterInput?
  var started = false
  // The sound so far, for the 5 s report: buffers written, buffers dropped (the writer wasn't
  // ready), and the total of the gaps between one buffer's end and the next one's start, which are
  // written as silence. audioEnd is where the sound written so far ends.
  var audioBuffers = 0
  var audioDropped = 0
  var audioGaps = 0.0
  var audioEnd: CMTime?
  var finishing = false
  var counts: [Int: Int] = [:]
  var lastReport = Date()

  func setup(width: Int, height: Int, fps: Int32, quality: Double, audio: Bool) throws {
    let writer = try AVAssetWriter(outputURL: outURL, fileType: .mp4)
    let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
      AVVideoCodecKey: AVVideoCodecType.hevc,
      AVVideoWidthKey: width,
      AVVideoHeightKey: height,
      AVVideoCompressionPropertiesKey: [AVVideoQualityKey: quality, AVVideoExpectedSourceFrameRateKey: Int(fps)],
    ])
    input.expectsMediaDataInRealTime = true
    writer.add(input)
    if audio {
      let audioInput = AVAssetWriterInput(mediaType: .audio, outputSettings: [
        AVFormatIDKey: kAudioFormatMPEG4AAC,
        AVSampleRateKey: 48000,
        AVNumberOfChannelsKey: 2,
        AVEncoderBitRateKey: 128000,
      ])
      audioInput.expectsMediaDataInRealTime = true
      writer.add(audioInput)
      self.audioInput = audioInput
    }
    writer.startWriting()
    self.writer = writer
    self.input = input
  }

  func stream(_ stream: SCStream, didOutputSampleBuffer buffer: CMSampleBuffer, of type: SCStreamOutputType) {
    if type == .audio { appendAudio(buffer); return }
    guard type == .screen, !finishing, let writer, let input else { return }
    let attachments = CMSampleBufferGetSampleAttachmentsArray(buffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]]
    let status = attachments?.first?[.status] as? Int ?? -1
    counts[status, default: 0] += 1
    // Every 5 s, how many frames came by status (0 complete, 1 idle, 2 blank, 3 suspended, 4 started, 5 stopped), to stderr.
    if Date().timeIntervalSince(lastReport) >= 5 {
      lastReport = Date()
      FileHandle.standardError.write("record: frames by status \\(counts.sorted { $0.key < $1.key })\\n".data(using: .utf8)!)
      if audioInput != nil {
        FileHandle.standardError.write("record: audio buffers \\(audioBuffers), dropped \\(audioDropped), gaps \\(String(format: "%.3f", audioGaps)) s\\n".data(using: .utf8)!)
      }
    }
    guard buffer.isValid, SCFrameStatus(rawValue: status) == .complete else { return }
    if !started {
      writer.startSession(atSourceTime: buffer.presentationTimeStamp)
      started = true
      audioEnd = buffer.presentationTimeStamp
      print("started \\(Date().timeIntervalSince1970)")
      fflush(stdout)
    }
    if input.isReadyForMoreMediaData { input.append(buffer) }
  }

  // Sound comes on the frames' queue and clock. Until the first frame starts the session there is
  // nothing to time it against, so it is dropped. The AAC track runs its buffers together whatever
  // their times say, so a gap (the game giving no sound for a while, as it loads, or a buffer
  // dropped here) would play everything after it early: it is filled with silence first. A buffer
  // that can't be written leaves audioEnd where it is, so the next one fills its place.
  func appendAudio(_ buffer: CMSampleBuffer) {
    guard !finishing, started, buffer.isValid, let audioInput else { return }
    let start = buffer.presentationTimeStamp
    if let end = audioEnd {
      let gap = (start - end).seconds
      if gap > 0.001 {
        guard fillSilence(from: end, to: start, like: buffer) else { audioDropped += 1; return }
        audioGaps += gap
      }
    }
    if audioInput.isReadyForMoreMediaData && audioInput.append(buffer) {
      audioBuffers += 1
      audioEnd = start + buffer.duration
    } else { audioDropped += 1 }
  }

  // Writes silence in the sound's own format, a second at most at a time. False when the writer
  // isn't ready for all of it: audioEnd says how far it got.
  func fillSilence(from: CMTime, to: CMTime, like buffer: CMSampleBuffer) -> Bool {
    guard let audioInput, let description = CMSampleBufferGetFormatDescription(buffer) else { return false }
    let format = AVAudioFormat(cmAudioFormatDescription: description)
    let rate = CMTimeScale(format.sampleRate)
    var left = AVAudioFrameCount(max(0, ((to - from).seconds * format.sampleRate).rounded()))
    var at = from
    while left > 0 {
      let frames = min(left, AVAudioFrameCount(rate))
      guard audioInput.isReadyForMoreMediaData, let pcm = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames) else { return false }
      pcm.frameLength = frames
      for part in UnsafeMutableAudioBufferListPointer(pcm.mutableAudioBufferList) { if let data = part.mData { memset(data, 0, Int(part.mDataByteSize)) } }
      var timing = CMSampleTimingInfo(duration: CMTime(value: 1, timescale: rate), presentationTimeStamp: at, decodeTimeStamp: .invalid)
      var silence: CMSampleBuffer?
      guard CMSampleBufferCreate(allocator: kCFAllocatorDefault, dataBuffer: nil, dataReady: false, makeDataReadyCallback: nil, refcon: nil, formatDescription: description, sampleCount: CMItemCount(frames), sampleTimingEntryCount: 1, sampleTimingArray: &timing, sampleSizeEntryCount: 0, sampleSizeArray: nil, sampleBufferOut: &silence) == noErr, let silence,
        CMSampleBufferSetDataBufferFromAudioBufferList(silence, blockBufferAllocator: kCFAllocatorDefault, blockBufferMemoryAllocator: kCFAllocatorDefault, flags: 0, bufferList: pcm.audioBufferList) == noErr,
        audioInput.append(silence)
      else { return false }
      at = at + CMTime(value: CMTimeValue(frames), timescale: rate)
      audioEnd = at
      left -= frames
    }
    return true
  }

  func stream(_ stream: SCStream, didStopWithError error: Error) {
    FileHandle.standardError.write("record: the stream stopped: \\(error)\\n".data(using: .utf8)!)
    finish(code: 1)
  }

  func finish(code: Int32) {
    queue.async {
      guard !self.finishing else { return }
      self.finishing = true
      guard let writer = self.writer, let input = self.input, self.started, writer.status == .writing else { exit(code) }
      input.markAsFinished()
      self.audioInput?.markAsFinished()
      writer.finishWriting { exit(writer.status == .completed ? code : 1) }
    }
  }
}

let recorder = Recorder()
var stream: SCStream?
func stop() {
  Task {
    try? await stream?.stopCapture()
    recorder.finish(code: 0)
  }
}

Task {
  do {
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
    guard let window = content.windows.first(where: { $0.windowID == windowID }) else {
      FileHandle.standardError.write("record: no window \\(windowID)\\n".data(using: .utf8)!)
      exit(3)
    }
    // The 16:9 picture at the bottom of the window: what sits above it is the title bar.
    let frame = window.frame
    let pictureHeight = min(frame.height, frame.width * 9 / 16)
    FileHandle.standardError.write("record: window \\(windowID) \\(window.owningApplication?.applicationName ?? "?") \\(Int(frame.width))x\\(Int(frame.height)) on screen: \\(window.isOnScreen)\\n".data(using: .utf8)!)
    // A window on a display of 1 pixel a point has fewer pixels than the recording is wide: it is
    // scaled up then, with no more detail than it had.
    let filter = SCContentFilter(desktopIndependentWindow: window)
    let scale = Double(SCShareableContent.info(for: filter).pointPixelScale)
    FileHandle.standardError.write("record: \\(scale)x, recording \\(width) wide\\(Double(frame.width) * scale < Double(width) ? ", scaled up from \\(Int(Double(frame.width) * scale)) pixels: the window is on a display of fewer pixels a point" : "")\\n".data(using: .utf8)!)
    let config = SCStreamConfiguration()
    config.sourceRect = CGRect(x: 0, y: frame.height - pictureHeight, width: frame.width, height: pictureHeight)
    config.width = width & ~1
    config.height = Int((Double(width) * Double(pictureHeight / frame.width)).rounded()) & ~1
    config.minimumFrameInterval = CMTime(value: 1, timescale: fps)
    config.showsCursor = false
    config.queueDepth = 8
    if withAudio {
      config.capturesAudio = true
      config.excludesCurrentProcessAudio = true
      config.sampleRate = 48000
      config.channelCount = 2
    }
    try recorder.setup(width: config.width, height: config.height, fps: fps, quality: quality, audio: withAudio)
    let started = SCStream(filter: filter, configuration: config, delegate: recorder)
    try started.addStreamOutput(recorder, type: .screen, sampleHandlerQueue: recorder.queue)
    if withAudio { try started.addStreamOutput(recorder, type: .audio, sampleHandlerQueue: recorder.queue) }
    try await started.startCapture()
    stream = started
  } catch {
    FileHandle.standardError.write("record: \\(error)\\n".data(using: .utf8)!)
    exit(1)
  }
}

var signals: [DispatchSourceSignal] = []
for number in [SIGINT, SIGTERM] {
  signal(number, SIG_IGN)
  let source = DispatchSource.makeSignalSource(signal: number, queue: .main)
  source.setEventHandler(handler: stop)
  source.resume()
  signals.append(source)
}
DispatchQueue.global().async {
  while readLine() != nil {}
  stop()
}
dispatchMain()
`;

/**
 * A recording of the game window under way: `into` is the time into the video now, in seconds, by
 * the recorder's own first-frame clock, 0 while it waits for its first frame, undefined once it exited without one; `failed` is set when the
 * helper exited before its first frame (no window, no permission, a stream error); `framed` once its first frame came.
 */
type Recording = { readonly into: () => number | undefined; readonly stop: () => Promise<void>; readonly failed: () => boolean; readonly framed: () => boolean };

/**
 * The recorder's HEVC quality (AVVideoQualityKey) when a request doesn't give one. At 0.5 the
 * hardware encoder made about 80 kbps of a 1280x720 tour, and smeared particles away.
 */
export const DEFAULT_VIDEO_QUALITY = 0.9;

/**
 * editor.recordTour: this adapter records a tour's game window when it asks for `video`, and the
 * game's sound with it when `video.audio` is set (ScreenCaptureKit's `capturesAudio`, the `record`
 * helper above).
 */
export async function recordTour(): Promise<{ readonly audio: boolean }> {
  return { audio: true };
}

/** The recording's file name in a tour's output folder; core's watch writes its timeline beside it (VIDEO_STOPS_FILE). */
export const VIDEO_FILE = "video.mp4";

/** Starts recording `window` into `<outputDir>/video.mp4`, giving the time into it for core's watch to note each Cue at. */
async function startRecording(context: HostContext, window: string, outputDir: string, video: NonNullable<CaptureTourRequest["video"]>, log: (line: string) => void): Promise<Recording> {
  const bin = await swiftTool(context, "record", RECORD_SWIFT);
  log(`recording window ${window}`);
  const args = [window, path.join(outputDir, VIDEO_FILE), String(video.width), String(video.fps), String(video.quality ?? DEFAULT_VIDEO_QUALITY), ...(video.audio ? ["audio"] : [])];
  const child = spawn(bin, args, { stdio: ["pipe", "pipe", "pipe"] });
  let startedAt: number | undefined;
  let gone = false;
  // Read as whole lines: a chunk can end inside "started <seconds>".
  let partial = "";
  child.stdout.setEncoding("utf8").on("data", (text: string) => {
    const lines = (partial + text).split("\n");
    partial = lines.pop()!;
    for (const line of lines) {
      const match = /^started ([0-9.]+)$/.exec(line.trim());
      if (!match || startedAt !== undefined) continue;
      startedAt = Number(match[1]);
    }
  });
  child.stderr.setEncoding("utf8").on("data", (text: string) => log(text.trim()));
  // A helper that can't start, or a pipe it has already closed, is logged, never thrown.
  child.on("error", (error) => log(`record helper: ${error.message}`));
  child.stdin.on("error", () => undefined);
  const exited = new Promise<void>((resolve) => {
    child.on("exit", (code) => {
      gone = true;
      if (startedAt === undefined) log(`record helper exited (${code ?? "killed"}) before its first frame`);
      resolve();
    });
    child.on("error", () => {
      gone = true;
      resolve();
    });
  });
  return {
    // A Cue between the helper's start and its first frame is at time 0, as the video begins there; none once it has exited without one.
    into: () => (startedAt !== undefined ? Date.now() / 1000 - startedAt : gone ? undefined : 0),
    stop: async () => {
      child.stdin.end();
      // Finishing the file is quick; one that hangs is killed, losing only its unwritten tail.
      const done = await Promise.race([exited.then(() => true), sleep(15).then(() => false)]);
      if (!done) child.kill("SIGKILL");
    },
    failed: () => gone && startedAt === undefined,
    framed: () => startedAt !== undefined,
  };
}

/**
 * Stops the tour's recording, if one is under way, and drops the timeline (VIDEO_STOPS_FILE) when no
 * recording reached its first frame: the watch noted Cues at 0 while the helper waited for one, and
 * a timeline beside an empty video.mp4 reads as a recording to cut, not as none.
 */
export async function finishRecording(live: { readonly recording?: Recording | undefined }, outputDir: string, log: (line: string) => void): Promise<void> {
  await live.recording?.stop().catch((error: unknown) => log(`couldn't finish the recording: ${(error as Error).message}`));
  if (live.recording?.framed()) return;
  await rm(path.join(outputDir, VIDEO_STOPS_FILE), { force: true }).catch((error: unknown) => log(`couldn't clear ${VIDEO_STOPS_FILE}: ${(error as Error).message}`));
}

/** A Swift helper, compiled once into the cache folder. */
async function swiftTool(context: HostContext, name: string, source: string): Promise<string> {
  const folder = path.join(context.requirePath("cacheDir"), "host-macos", "bin");
  const bin = path.join(folder, name);
  const sourceFile = `${bin}.swift`;
  const current = existsSync(bin) && existsSync(sourceFile) && (await readFile(sourceFile, "utf8")) === source;
  if (!current) {
    await mkdir(folder, { recursive: true });
    // The source is kept beside the binary only once it compiled, so a failed rebuild is tried again.
    const draft = `${bin}.draft.swift`;
    await writeFile(draft, source);
    await run("swiftc", ["-O", "-o", bin, draft]);
    await rename(draft, sourceFile);
  }
  return bin;
}

const osascript = async (script: string, args: readonly string[] = [], language: "AppleScript" | "JavaScript" = "AppleScript"): Promise<string> =>
  (await run("osascript", ["-l", language, "-e", script, ...args])).stdout;
const quietly = async (script: string, args: readonly string[] = []): Promise<string> => osascript(script, args).catch(() => "");

const windowList = (owner: string): Promise<string> => osascript(WINDOW_LIST, [owner], "JavaScript").catch(() => "");

/** The folder the game saves its banks in (`game.banksDir`). */
export async function banksDir(): Promise<string> {
  return BANKS;
}

/** Whether any game runs: what attaching to the author's game and the broker's hold ask. */
export async function gameRunning(): Promise<boolean> {
  return (await macSystem.list()).length > 0;
}

/** Every running game, with its start time. */
export const listGames = (): Promise<GameProcess[]> => macSystem.list();

/** Ends this game and no other (games.ts says why not by its own quit). */
export const quitGame = (request: { readonly game: GameProcess; readonly log?: (line: string) => void }): Promise<"closed" | "killed" | "gone"> =>
  quitOwnedGame(request.game, macSystem, request.log ?? (() => undefined));

/** The game's main window id, for `screencapture -l`. */
async function gameWindow(): Promise<string | undefined> {
  for (const line of (await windowList("SC2")).split("\n")) {
    const fields = line.split("\t");
    if (fields[4] === "StarCraft II") return fields[2];
  }
  return undefined;
}

/** Whether the Editor shows the map; asks Accessibility and the window server, whose titles lag behind. */
async function mapOpen(mapPath: string): Promise<boolean> {
  const titles = (await quietly(AX_WINDOWS)) + (await windowList(EDITOR));
  return titles.includes(captureFragment(mapPath));
}

/** Closes a capture copy without saving; whether it's closed. */
async function closeMap(context: HostContext, mapPath: string, log: (line: string) => void): Promise<boolean> {
  const dialog = await swiftTool(context, "dialog", DIALOG_SWIFT);
  const guardBin = await swiftTool(context, "focus-guard", FOCUS_GUARD_SWIFT);
  for (let attempt = 0; attempt < 5; attempt++) {
    if (!(await mapOpen(mapPath))) return true;
    const fragment = captureFragment(mapPath);
    if ((await quietly(CLOSE_PREPARE, [fragment])).trim() === "open") {
      // Only the menu closes just this document, and it needs the Editor in front for a moment. Never
      // the window's close button, though it works in the background: it quit the whole Editor
      // (2026-12-27), and with it whatever maps the author had open.
      // The guard gives the front back, not returningFocus: System Events answers nothing until the
      // Editor has closed the map, which kept the Editor in front for 4 s (2026-12-27), so the hold
      // has a limit. The guard runs on a little, since the Editor can come forward again once the map has closed.
      const guard = startFocusGuard(guardBin, 120, () => undefined, CLOSE_HOLD_SECONDS);
      await quietly(MENU_CLICK, [fragment, "File", "Close", "10"]);
      guard.giveBack();
      await sleep(1.5);
      await quietly(ANSWER_SAVE, [fragment]);
      await sleep(1);
      guard.stop();
    }
    await sleep(2);
    if (!(await mapOpen(mapPath))) return true;
    // The prompt read by OCR, where a long path can wrap: the capture folder is enough there, since
    // only capture copies are ever in it.
    await returningFocus(() => run(dialog, [EDITOR, `${CAPTURE_MAPS_FOLDER}/`, "Don't Save"]).catch(() => undefined));
    await sleep(2);
  }
  if (!(await mapOpen(mapPath))) return true;
  log(`WARNING: ${path.basename(mapPath)} is still open in the Editor`);
  return false;
}

/** An AppleScript string literal: only backslashes and double quotes need escaping. */
const appleString = (text: string): string => `"${text.replace(/[\\"]/g, (c) => `\\${c}`)}"`;

async function notify(title: string, message: string): Promise<void> {
  await quietly(`display notification ${appleString(message)} with title ${appleString(title)} sound name "Glass"`);
}

/**
 * Closes, without saving, every capture copy the Editor has open (any document whose window title
 * shows a copy in <cacheDir>/capture/maps/), after quitting the games it is given: the capture's own,
 * which the broker recorded. Another game is left running. The Editor Broker runs this as it starts and after a failed tour.
 */
export async function closeCaptureCopies(request: { readonly log?: (line: string) => void; readonly games?: readonly GameProcess[] }, context: HostContext): Promise<void> {
  const log = request.log ?? (() => undefined);
  // Only the games the broker recorded as a capture's; one it didn't is the author's to quit.
  for (const game of request.games ?? []) await quitGame({ game, log });
  const maps = path.join(context.requirePath("cacheDir"), CAPTURE_MAPS_FOLDER);
  const titles = (await quietly(AX_WINDOWS)) + "\n" + (await windowList(EDITOR));
  // Only this machine's capture folder: a copy under another cache's folder isn't this broker's to
  // close. Titles shorten the path, so a title showing the full path counts, and otherwise only a
  // name the broker made (ending in its job id) whose copy is on disk here, never an author's own
  // map that shares a name with an old copy.
  const names = new Set(
    titledMapNames(titles).filter(
      (name) => titles.includes(path.join(maps, name)) || (BROKER_COPY_NAME.test(name) && existsSync(path.join(maps, name))),
    ),
  );
  if (names.size === 0) return;
  if (!request.games?.length && (await gameRunning())) log("a game is running that this tool didn't start: left running");
  for (const name of names) {
    log(`closing ${name}`);
    await closeMap(context, path.join(maps, name), log);
  }
}

/** What the watch's world shares with captureTour: the bank, the crop helper, the game check, and what its finally cleans up. */
type MacWorldParts = {
  readonly bankFile: string;
  readonly crop: string;
  readonly gameUp: () => Promise<boolean>;
  /** Each frame's crop (and a late frame's deletion after it), by the frame, for captureTour to wait for. */
  readonly shrinking: Map<string, Promise<unknown>>;
  /** The recording once poll() starts it, for captureTour to stop. */
  readonly live: { recording?: Recording | undefined };
  /** Whether the game has stopped to ask for a Battle.net sign-in; without it, the watch doesn't look. */
  readonly signIn?: () => Promise<boolean>;
  /** Whether the game has loaded the map; without it, the watch can't tell a script that never ran from a slow load. */
  readonly mapLoaded?: () => Promise<boolean>;
  /** Stops keeping the game from the front, for the keys that need it there. */
  readonly stopGuard?: () => void;
  readonly log: (line: string) => void;
};

/**
 * The game opened Battle.net's sign-in page instead of the map. On macOS 27.2 its browser crashes on
 * that page over and over, so nobody can sign in there and the map never loads (2026-12-23, 2026-12-27).
 */
export class SignInAsked extends Error {
  constructor() {
    super("Battle.net asked the game to sign in, so it never loaded the map");
  }
}

/** Runs a tour, and once more from the start when the game asked to sign in: the next game has loaded its map each time. */
export async function retryingSignIn<T>(attempt: () => Promise<T>, log: (line: string) => void): Promise<T> {
  try {
    return await attempt();
  } catch (error) {
    if (!(error instanceof SignInAsked)) throw error;
    log(`${error.message}; trying once more with a new game`);
  }
  try {
    return await attempt();
  } catch (error) {
    if (!(error instanceof SignInAsked)) throw error;
    throw new Error(`${error.message}, twice in a row. Start StarCraft II from the Battle.net app and sign in, then capture again.`);
  }
}

/**
 * The watch's world on the Mac: the game's processes, the bank on disk, `screencapture` of the game
 * window, and, each pass, the window's size and the recorder. Recording waits until the game
 * window is smaller than the display (RECORD_WINDOW), which the game allows only once it has
 * loaded; tried once a second until then, and a recorder that exits before its first frame is
 * started again, up to RECORD_TRIES times. Still frames want a window bigger than the one a
 * recording leaves (STILL_WINDOW), tried once a second up to STILL_RESIZE_TRIES times.
 */
export function macWorld(request: CaptureTourRequest, context: HostContext, parts: MacWorldParts): TourWorld {
  const { bankFile, crop, gameUp, shrinking, live, signIn, mapLoaded, stopGuard, log } = parts;
  // Looked for once a second until the first Stop, which only a loaded map announces.
  let loading = signIn !== undefined;
  let lastSignIn = 0;
  let lastLoadCheck = 0;
  let lastResize = 0;
  let resizeTries = 0;
  let recordTries = 0;
  let stillSized = false;
  let stillTries = 0;
  let loggedPixels = false;
  let warnedNoWindow = false;
  const poll = async (): Promise<void> => {
    if (loading && Date.now() - lastSignIn >= 1000) {
      lastSignIn = Date.now();
      if (await signIn?.().catch(() => false)) throw new SignInAsked();
    }
    if (live.recording?.failed()) {
      live.recording = undefined;
      if (recordTries >= RECORD_TRIES) log(`no video: the recorder failed ${recordTries} times`);
    }
    if (request.video && !live.recording && recordTries < RECORD_TRIES && Date.now() - lastResize >= 1000) {
      lastResize = Date.now();
      const window = await gameWindow();
      const size = window ? (await quietly(RESIZE_GAME, [String(RECORD_WINDOW.width), String(RECORD_WINDOW.height)])).trim() : "";
      if (window && size === `${RECORD_WINDOW.width}, ${RECORD_WINDOW.height}`) {
        recordTries++;
        live.recording = await startRecording(context, window, request.outputDir, request.video, log);
        log(`game window resized to ${size}; recording it to ${path.join(request.outputDir, VIDEO_FILE)}`);
      } else if (window && ++resizeTries % 10 === 0) {
        log(`no recording yet: the game window is ${size || "not answering"}, and recording waits for ${RECORD_WINDOW.width}, ${RECORD_WINDOW.height}`);
      }
    }
    if (!request.video && !stillSized && stillTries < STILL_RESIZE_TRIES && Date.now() - lastResize >= 1000) {
      lastResize = Date.now();
      stillTries++;
      const size = (await gameWindow()) ? (await quietly(RESIZE_GAME, [String(STILL_WINDOW.width), String(STILL_WINDOW.height)])).trim() : "";
      if (size === `${STILL_WINDOW.width}, ${STILL_WINDOW.height}`) {
        stillSized = true;
        log(`game window resized to ${size} for still frames`);
      } else if (stillTries === STILL_RESIZE_TRIES) {
        log(`couldn't resize the game window to ${STILL_WINDOW.width}, ${STILL_WINDOW.height} (it is ${size || "not answering"}): frames are shot at its own size`);
      }
    }
  };
  return {
    gameRunning: gameUp,
    // When the game saved the bank, read before its content: a save in between only makes the Stop's hold look earlier.
    readBank: async () => {
      if (!existsSync(bankFile)) return { text: "" };
      const savedAt = (await stat(bankFile).catch(() => undefined))?.mtimeMs;
      const text = await readFile(bankFile, "utf8");
      return savedAt === undefined ? { text } : { text, savedAt };
    },
    // Captured losslessly, then cropped, scaled and encoded as JPEG once, while the watch goes on.
    capture: async (frame) => {
      loading = false;
      const window = await gameWindow();
      if (!window) {
        if (!warnedNoWindow) log(`${path.basename(frame)}: no game window to capture`);
        warnedNoWindow = true;
        return false;
      }
      const raw = `${frame}.capture.png`;
      try {
        await run("screencapture", ["-x", "-o", "-t", "png", "-l", window, raw]);
      } catch {
        return false;
      }
      if (!stillSized && !request.video) log(`${path.basename(frame)}: taken before the window was resized`);
      // The first screenshot's size, read with the crop rather than before returning, so the watch
      // times the frame against its hold as soon as the screenshot is taken.
      const pixels = loggedPixels
        ? Promise.resolve()
        : run("sips", ["-g", "pixelWidth", "-g", "pixelHeight", raw])
            .catch(() => ({ stdout: "" }))
            .then(({ stdout }) => {
              const [width, height] = ["pixelWidth", "pixelHeight"].map((key) => new RegExp(`${key}: (\\d+)`).exec(stdout)?.[1] ?? "?");
              log(`the game window's screenshot is ${width}x${height} pixels, shrunk to ${request.width} wide`);
            });
      loggedPixels = true;
      // The window's title bar cut off the top, down to the asked width, in one encode.
      shrinking.set(
        frame,
        pixels
          .then(() => run(crop, [raw, frame, String(request.quality / 100), String(request.width)]))
          .catch(() => undefined)
          .finally(() => rm(raw, { force: true })),
      );
      return true;
    },
    // A late frame's crop may still be writing it: it's deleted once that's done, in the background,
    // so the watch goes on to the next Stop. captureTour waits for it with the other crops.
    discard: async (frame) => {
      const cropped = shrinking.get(frame) ?? Promise.resolve();
      shrinking.set(
        frame,
        cropped.then(() => rm(frame, { force: true })).catch((error: unknown) => log(`couldn't delete late frame ${path.basename(frame)}: ${(error as Error).message}`)),
      );
    },
    // The game ignores keys sent to it in the background. The guard would take the front back
    // before the key, which would then land in the author's app, so it stops first.
    pressSpace: async () => {
      stopGuard?.();
      await returningFocus(() => quietly(PRESS_SPACE));
    },
    // Once a second: a recording's watch passes ten times as often.
    ...(mapLoaded
      ? {
          mapLoaded: async () => {
            if (Date.now() - lastLoadCheck < 1000) return false;
            lastLoadCheck = Date.now();
            return mapLoaded();
          },
        }
      : {}),
    record: (line) => appendFile(path.join(request.outputDir, "stops.txt"), line),
    wait: async (seconds) => {
      await sleep(seconds);
    },
    now: Date.now,
    log,
    poll,
    // Each start is a take: one started again overwrites video.mp4, so core drops the Cues timed in the last.
    ...(request.video ? { recorder: { cue: () => live.recording?.into(), take: () => recordTries } } : {}),
  };
}

/** Films the map, trying once more when the game stops at Battle.net's sign-in page. */
export const captureTour = (request: CaptureTourRequest, context: HostContext): Promise<CaptureTourResult> =>
  retryingSignIn(() => captureOnce(request, context), request.log ?? (() => undefined));

/** One try: opens the map, starts its game, watches the tour, then ends the game and closes the map, however it went. */
async function captureOnce(request: CaptureTourRequest, context: HostContext): Promise<CaptureTourResult> {
  const log = request.log ?? (() => undefined);
  // Checked at every wait and stop: a cancelled tour stops there and cleans up in the finally below.
  const signal = request.signal;
  const stopIfCancelled = () => {
    if (signal?.aborted) throw new Error("the capture was cancelled");
  };
  // Every wait is for the Editor or the game to start, and neither comes with the screen locked or off.
  const waitFor = (seconds: number, every: number, check: () => Promise<boolean>) => waitUntil(seconds, every, whileScreenOn(check), signal);
  const maps = path.join(context.requirePath("cacheDir"), CAPTURE_MAPS_FOLDER);
  const mapPath = path.resolve(request.mapPath);
  if (!request.attach && path.dirname(mapPath) !== maps) {
    throw new Error(`editor.captureTour closes its map without saving, so it only takes maps in ${maps}; ${mapPath} isn't there`);
  }
  // Before anything is opened, and before the display is woken: waking it doesn't unlock it.
  await refuseLockedScreen();
  // Without Screen Recording, macOS hides other apps' window titles, so the game window is never
  // found and every stop is skipped; refuse before opening anything.
  const access = (await run(await swiftTool(context, "screen-access", SCREEN_ACCESS_SWIFT), []).catch(() => ({ stdout: "" }))).stdout.trim();
  if (access === "denied") {
    throw new Error(
      "Screen Recording isn't allowed for the app running this capture, so it can't find or capture the game window. " +
        "Turn it on in System Settings > Privacy & Security > Screen & System Audio Recording for that app (the terminal, or T3 Code), then quit and reopen it. " +
        "An Editor Broker it started inherits the permission, so stop a running broker too.",
    );
  }
  const crop = await swiftTool(context, "crop", CROP_SWIFT);
  // Compiled now, not in the watch loop, where a first build takes several seconds.
  if (request.video) await swiftTool(context, "record", RECORD_SWIFT);
  const guardBin = await swiftTool(context, "focus-guard", FOCUS_GUARD_SWIFT);
  const bankFile = path.join(BANKS, `${request.bank}.SC2Bank`);
  await mkdir(request.outputDir, { recursive: true });
  // Keep the display awake for the whole run: a sleeping or locked screen stops every capture.
  await run("caffeinate", ["-u", "-t", "2"]).catch(() => undefined);
  const awake = spawn("caffeinate", ["-d", "-w", String(process.pid)], { stdio: "ignore" });
  // Opening the map and closing it both restore a minimized Terrain window; the author's is put away again.
  let terrainWasMinimized = false;
  let guard: FocusGuard | undefined;
  // Set once this run may have opened the map or started the game; whatever ends the run then
  // quits the game and closes the map.
  let touchedEditor = false;
  // The game this capture starts, once it appears: the only one it asks about or quits. Attaching, the author's game is watched and left alone.
  const own = ownedGame(macSystem, request.onGameStarted);
  const gameUp = request.attach ? gameRunning : () => own.running();
  const signIn = async (): Promise<boolean> => {
    const game = own.game();
    return game !== undefined && askedToSignIn(game);
  };
  // Each frame's crop, by the frame: a late frame is deleted once its crop is done.
  const shrinking = new Map<string, Promise<unknown>>();
  // Attached to a game already running, the bank may still hold an earlier run's last stop (-1);
  // that content is ignored until the game saves the bank again.
  let leftover: string | undefined;
  const live: { recording?: Recording | undefined } = {};
  let result: CaptureTourResult;
  let closed = true;
  // Before this run could have started its game: an earlier game's logs are older.
  const began = Date.now();
  try {
    stopIfCancelled();
    if (request.attach) {
      if (!(await gameUp())) throw new Error("no game is running to watch");
      leftover = existsSync(bankFile) ? await readFile(bankFile, "utf8") : undefined;
    } else {
      await rm(bankFile, { force: true });
      // A game already running isn't this capture's: it refuses, unless the request says to quit it.
      if (request.quitOtherGames) await quitForeignGames(macSystem, log);
      else await refuseForeignGame(macSystem);
      // A copy left open by an earlier run would be tested as it was: opening only brings it forward.
      if (await mapOpen(mapPath)) {
        log("closing a stale copy");
        await closeMap(context, mapPath, log);
        if (await mapOpen(mapPath)) throw new Error(`a stale copy of ${path.basename(mapPath)} is still open in the Editor`);
      }
      stopIfCancelled();
      await request.writeMap?.();
      terrainWasMinimized = (await quietly(TERRAIN_STATE)).trim() === "minimized";
      touchedEditor = true;
      // By the folder, not its ComponentList.SC2Components: opened by its component list, the copy's
      // Test Document game runs without the tour's script (a black world, no stop ever announced).
      // The Editor comes forward by itself as it opens a map, even with -g, so the guard starts first.
      guard = startFocusGuard(guardBin, GUARD_LIFE_SECONDS, log);
      await run("open", ["-g", "-a", context.requirePath("editorPath"), mapPath]);
      const opened = await waitFor(300, 2, () => mapOpen(mapPath));
      stopIfCancelled();
      if (!opened) {
        throw new Error(`the Editor never opened ${path.basename(mapPath)}`);
      }
      await waitFor(600, 2, async () => !(await quietly(AX_WINDOWS)).includes("Activity - "));
      stopIfCancelled();
      await sleep(2);
      // A press that works starts the game within about a second; one soon after the map opened can do
      // nothing (6 s after, 2026-12-27). It isn't pressed twice: the one time it was, the Editor hung
      // for good in the File > Close that followed.
      let compileErrors = false;
      const pressed = (await osascript(PRESS_TEST, [captureFragment(mapPath), "15"]).catch(() => "")).includes("pressed");
      if (pressed) log("Test Document pressed (in the background)");
      let started = pressed && (await waitFor(PRESS_SECONDS, 1, gameUp));
      stopIfCancelled();
      if (!started) compileErrors = (await windowList(EDITOR)).includes("Script Compile Errors");
      if (!started && !compileErrors) {
        log("Test Document's button didn't start the game; using the menu (takes focus)");
        // The menu needs the Editor in front, and the author may be asked to click it: the guard leaves it be.
        guard?.gameOnly();
        const clicked = await returningFocus(() => osascript(MENU_CLICK, [captureFragment(mapPath), "File", "Test Document", "15"]).catch(() => ""));
        if (clicked.includes("clicked")) log("Test Document clicked");
        started = await waitFor(30, 2, gameUp);
        stopIfCancelled();
      }
      if (!started) {
        log("couldn't bring the Editor forward; trying again every 30 s, or waiting for File > Test Document (15 min)");
        await notify("Camera tour capture", `Capture is waiting for the Editor. Stop typing for a moment, or click File > Test Document in the window for ${path.basename(mapPath)}. Capture starts by itself.`);
        // macOS refuses to bring the Editor forward only while someone is using another app, so a
        // later try gets through once they pause. The game takes a few seconds to appear after a
        // click, so tries are spaced well apart and never made while it's starting.
        let lastTry = Date.now();
        await waitFor(900, 2, async () => {
          compileErrors = (await windowList(EDITOR)).includes("Script Compile Errors");
          if (compileErrors || (await gameUp())) return true;
          if (Date.now() - lastTry >= RAISE_RETRY_MS) {
            lastTry = Date.now();
            const retried = await returningFocus(() => osascript(MENU_CLICK, [captureFragment(mapPath), "File", "Test Document", "2"]).catch(() => ""));
            if (retried.includes("clicked")) log("Test Document clicked");
          }
          return false;
        });
        stopIfCancelled();
        if (compileErrors && !(await gameUp())) {
          throw new Error(`the Editor shows script compile errors for ${path.basename(mapPath)}`);
        }
      }
      if (!(await gameUp())) {
        throw new Error("the game never started");
      }
      guard?.gameOnly();
      setTimeout(() => guard?.stop(), GUARD_SECONDS * 1000).unref();
    }
    log("game started; it can sit behind other windows now (don't minimize it)");

    result = await watchTour({ ...request, ...(leftover !== undefined ? { leftover } : {}) }, macWorld(request, context, { bankFile, crop, gameUp, shrinking, live, ...(request.attach ? {} : { signIn, mapLoaded: () => mapLoadedSince(began) }), stopGuard: () => guard?.stop(), log }));
  } finally {
    // Before closeMap, which needs the Editor in front: a run that ended before its game started still guards against it.
    guard?.stop();
    // Whatever went wrong recording, the rest still runs: the shrinks, quitting the game, closing the map.
    await finishRecording(live, request.outputDir, log);
    await Promise.all(shrinking.values());
    if (touchedEditor) {
      // A game that appeared since the last look is this capture's too.
      await own.running().catch(() => false);
      const game = own.game();
      if (game) await quitOwnedGame(game, macSystem, log).catch((error: unknown) => log(`couldn't quit the game: ${(error as Error).message}`));
      closed = await closeMap(context, mapPath, log).catch((error: unknown) => {
        log(`couldn't close ${path.basename(mapPath)}: ${(error as Error).message}`);
        return false;
      });
      if (terrainWasMinimized) await quietly(MINIMIZE_TERRAIN);
    }
    awake.kill();
  }
  return closed ? result : { ...result, leftOpen: true };
}

/** Polls `check` every `every` seconds for up to `seconds`; whether it came true. Gives up, false, once `signal` is aborted. */
async function waitUntil(seconds: number, every: number, check: () => Promise<boolean>, signal?: AbortSignal): Promise<boolean> {
  for (let waited = 0; waited < seconds; waited += every) {
    if (signal?.aborted) return false;
    if (await check()) return true;
    await sleep(every);
  }
  return !signal?.aborted && check();
}

/** Captures the game window, else the Editor's frontmost window, as JPEG or PNG by the path's extension. */
export async function captureScreen({ outputPath }: { readonly outputPath: string }): Promise<void> {
  const editor = (await windowList(EDITOR))
    .split("\n")
    .map((line) => line.split("\t"))
    .find((fields) => fields[1] === "L0" && fields[4]);
  const window = (await gameWindow()) ?? editor?.[2];
  if (!window) throw new Error("neither the game nor the Editor has a window to capture");
  const format = path.extname(outputPath).toLowerCase() === ".png" ? "png" : "jpg";
  await run("screencapture", ["-x", "-o", "-t", format, "-l", window, outputPath]);
}
