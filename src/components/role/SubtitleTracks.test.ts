import { describe, expect, it } from "vitest";
import type { VideoContent } from "@/lib/cms/types";
import { localSubtitles, subtitlesFrom, subtitlesToStore } from "./SubtitleTracks";

const FILE = (name: string) => `https://x.public.blob.vercel-storage.com/${name}`;
const video = (captions: VideoContent["captions"]): VideoContent => ({ provider: "file", src: FILE("v.mp4"), captions });

describe("a video's subtitles, one file per language (D122)", () => {
  it("adding a language keeps the ones already there", () => {
    const tracks = subtitlesFrom(video([{ src: FILE("en.vtt"), label: "English", lang: "en", default: true }]), "de");
    tracks.de = { ...tracks.de, src: FILE("de.vtt") };
    tracks.el = { ...tracks.el, src: FILE("el.vtt") };
    expect(subtitlesToStore(tracks)).toEqual([
      { src: FILE("en.vtt"), label: "English", lang: "en", default: true },
      { src: FILE("de.vtt"), label: "Deutsch", lang: "de" },
      { src: FILE("el.vtt"), label: "Ελληνικά", lang: "el" },
    ]);
  });

  it("stores exactly one default whatever languages there are, and none for no files", () => {
    const tracks = subtitlesFrom(video([{ src: FILE("el.vtt"), label: "", lang: "el" }]), "en");
    expect(subtitlesToStore(tracks)).toEqual([{ src: FILE("el.vtt"), label: "Ελληνικά", lang: "el", default: true }]);
    expect(subtitlesToStore(subtitlesFrom(null, "en"))).toBeUndefined();
  });

  it("opens a file stored in no content language under the one being edited, and keeps a name of its own", () => {
    const tracks = subtitlesFrom(video([{ src: FILE("x.vtt"), label: "Untertitel für Gehörlose", lang: "" }]), "de");
    expect(tracks.de).toMatchObject({ src: FILE("x.vtt"), label: "Untertitel für Gehörlose" });
    expect(tracks.en.src).toBe("");
  });

  it("tells the languages whose file is still only in the browser", () => {
    const tracks = subtitlesFrom(video([{ src: FILE("en.vtt"), label: "English", lang: "en" }]), "en");
    tracks.el = { ...tracks.el, src: "blob:https://seq-elevate.eu/1", uploaded: true };
    expect(localSubtitles(tracks)).toEqual(["el"]);
  });
});
