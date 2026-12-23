import { describe, it, expect, vi } from "vitest";
import { createElement } from "react";

vi.mock("@/i18n/navigation", async () => {
  const { createElement: h } = await import("react");
  return {
    Link: ({ href, ...rest }: { href: string }) => h("a", { href: `/en${href}`, ...rest }),
  };
});

import { ContentLangContext } from "./CourseText";
import {
  ExternalVideo,
  InteractiveVideoPlayer,
  NARROW_PLAYER_PX,
  QuizOverlay,
  VideoStatus,
  YouTubeGate,
  followNativeVideo,
  gateFits,
  gateStateFor,
  youTubePlayerOptions,
} from "./InteractiveVideoPlayer";
import { elements, renderIn, textOf } from "./sectioned/render.test-helpers";
import type { VideoContent } from "@/lib/cms/types";

/**
 * Found by the final verification's load run (the recorded walk's video
 * lesson): a lesson video the page arrives with starts loading before the
 * page's scripts run. When its length was known before the player listened
 * — "loadedmetadata" already past — the player never learned it, so the
 * questions' place on the timeline and "This video pauses to ask you a
 * quick question." never showed. e2e: r2-player.spec.ts, "a lesson video
 * that has its length before the page's scripts run…".
 */

/** A <video> as the engine sees it, with its events fired by hand. */
function fakeVideo(state: { readyState: number; duration: number }) {
  const listeners = new Map<string, Set<() => void>>();
  return {
    currentTime: 0,
    ...state,
    addEventListener: vi.fn((type: string, fn: () => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    }),
    removeEventListener: vi.fn((type: string, fn: () => void) => {
      listeners.get(type)?.delete(fn);
    }),
    fire(type: string) {
      for (const fn of listeners.get(type) ?? []) fn();
    },
    listening: () => [...listeners.values()].reduce((n, s) => n + s.size, 0),
  };
}

describe("followNativeVideo", () => {
  it("reads the length at once when the video already has it (loaded before the player listened)", () => {
    const video = fakeVideo({ readyState: 4, duration: 12 });
    const onDuration = vi.fn();
    followNativeVideo(video as unknown as HTMLVideoElement, () => {}, onDuration);
    expect(onDuration).toHaveBeenCalledWith(12);
  });

  it("waits for the length when the video doesn't have it yet", () => {
    const video = fakeVideo({ readyState: 0, duration: NaN });
    const onDuration = vi.fn();
    followNativeVideo(video as unknown as HTMLVideoElement, () => {}, onDuration);
    expect(onDuration).not.toHaveBeenCalled();
    video.duration = 9;
    video.fire("loadedmetadata");
    expect(onDuration).toHaveBeenCalledWith(9);
  });

  it("reports the time as it plays and when it is moved, and stops listening when told", () => {
    const video = fakeVideo({ readyState: 0, duration: NaN });
    const onTime = vi.fn();
    const stop = followNativeVideo(video as unknown as HTMLVideoElement, onTime, () => {});
    video.currentTime = 3;
    video.fire("timeupdate");
    video.currentTime = 6;
    video.fire("seeked");
    expect(onTime.mock.calls).toEqual([[3], [6]]);
    stop();
    expect(video.listening()).toBe(0);
  });
});

/*
 * Release 3 (D91, spec 10.2, UE2): nothing from YouTube loads until the
 * viewer asks. Release 2 mounted YouTube's player script and frame as the
 * lesson rendered, from www.youtube.com, with no click.
 */
const YT: VideoContent = {
  provider: "youtube",
  src: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  title: "A talk",
  cues: [{ id: "c1", atSeconds: 5, question: "Q?", options: [{ id: "a", text: "A" }], correctOptionId: "a" }],
};

describe("the YouTube gate", () => {
  it("renders no frame, script or thumbnail before the press: the gate, the privacy notice and the watch link", () => {
    const html = renderIn(createElement(InteractiveVideoPlayer, { video: YT }));
    expect(html).not.toMatch(/<iframe|<script|ytimg|youtube-nocookie|iframe_api/);
    const text = textOf(html);
    expect(text).toContain(
      "This video is on YouTube. When you play it, YouTube (Google) receives your IP address and browser details and may set cookies."
    );
    expect(text).toContain("Play video (loads YouTube)");
    expect(html).toContain('href="/en/legal/privacy"');
    // At least 24 px high, however short its line (WCAG 2.5.8; English is one short line).
    expect(/<a[^>]*href="\/en\/legal\/privacy"[^>]*>/.exec(html)?.[0]).toMatch(/class="[^"]*\bmin-h-6\b/);
    expect(html).toContain('href="https://www.youtube.com/watch?v=dQw4w9WgXcQ"');
    expect(html).toContain('target="_blank"');
    // The status line focus will move to is there from the start, empty.
    const status = elements(html, "p").find((p) => p.attrs.includes('role="status"'));
    expect(status).toMatchObject({ inner: "" });
    expect(status?.attrs).toContain('tabindex="-1"');
  });

  it("puts the gate below the 16:9 box until the player is measured wide enough, never inside it", () => {
    const html = renderIn(createElement(InteractiveVideoPlayer, { video: YT }), "de");
    const box = html.indexOf("aspect-video");
    const gate = html.indexOf('data-testid="youtube-gate"');
    const boxEnd = html.indexOf("</div></div>", box);
    expect(gate).toBeGreaterThan(boxEnd);
    expect(textOf(html)).toContain("Video abspielen (lädt YouTube)");
  });

  it("fits inside the box only at 480 px or more, with the default text size", () => {
    expect(gateFits(null, null)).toBe(false);
    expect(gateFits(NARROW_PLAYER_PX - 1, null)).toBe(false);
    expect(gateFits(320, "xl")).toBe(false);
    expect(gateFits(800, "lg")).toBe(false);
    expect(gateFits(800, "xl")).toBe(false);
    expect(gateFits(NARROW_PLAYER_PX, null)).toBe(true);
    expect(gateFits(800, "normal")).toBe(true);
  });

  it("renders the gate's own text and buttons wherever it is placed", () => {
    for (const inside of [true, false]) {
      const html = renderIn(createElement(YouTubeGate, { videoId: "dQw4w9WgXcQ", onPlay: () => {}, inside }), "el");
      expect(textOf(html)).toContain("Αναπαραγωγή βίντεο (φορτώνει το YouTube)");
      expect(html).toContain("<button");
      expect(html).toContain("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    }
  });

  it("loads the player from youtube-nocookie.com, starting at once, after the press", () => {
    const onReady = () => {};
    expect(youTubePlayerOptions("dQw4w9WgXcQ", { onReady })).toEqual({
      host: "https://www.youtube-nocookie.com",
      videoId: "dQw4w9WgXcQ",
      playerVars: { rel: 0, playsinline: 1, autoplay: 1 },
      events: { onReady },
    });
  });

  it("asks again for another video: a press plays only the video it was for", () => {
    // The editor's live preview keeps one player while its link changes.
    const pressed = { videoId: "dQw4w9WgXcQ", state: "loading" as const };
    expect(gateStateFor(pressed, "dQw4w9WgXcQ")).toBe("loading");
    expect(gateStateFor({ ...pressed, state: "failed" }, "dQw4w9WgXcQ")).toBe("failed");
    expect(gateStateFor(pressed, "e2eVideo002")).toBe("gate");
    expect(gateStateFor({ ...pressed, state: "failed" }, "e2eVideo002")).toBe("gate");
    expect(gateStateFor(pressed, null)).toBe("gate");
    expect(gateStateFor({ videoId: null, state: "gate" }, "dQw4w9WgXcQ")).toBe("gate");
  });

  it("says on the status line that it is loading, or that it can't be played here with the watch link", () => {
    const loading = renderIn(createElement(VideoStatus, { state: "loading", videoId: "dQw4w9WgXcQ" }));
    expect(textOf(loading)).toBe("Loading the video… If it doesn't start, press play.");
    const failed = renderIn(createElement(VideoStatus, { state: "failed", videoId: "dQw4w9WgXcQ" }));
    expect(textOf(failed)).toContain("This video can't be played here.");
    expect(failed).toContain('href="https://www.youtube.com/watch?v=dQw4w9WgXcQ"');
    expect(failed).toMatch(/role="status"/);
  });
});

describe("a video on another host (stored before Release 3)", () => {
  it("is a link out: no video element, nothing loaded from that host", () => {
    for (const video of [
      { provider: "file" as const, src: "https://cdn.example.org/v.mp4", external: true },
      // A YouTube row whose link can't be read.
      { provider: "youtube" as const, src: "https://vimeo.com/123" },
    ]) {
      const html = renderIn(createElement(InteractiveVideoPlayer, { video }));
      expect(html).not.toMatch(/<video|<iframe|<track/);
      expect(textOf(html)).toContain("This video is on another website.");
      expect(html).toContain(`href="${video.src}"`);
      expect(textOf(html)).toContain("Open the video (new tab)");
    }
    expect(textOf(renderIn(createElement(ExternalVideo, { src: "https://x/v.mp4", inside: true }), "de"))).toContain(
      "Video öffnen (neuer Tab)"
    );
  });

  it("a YouTube link stored as a file goes behind the gate, never into the native player", () => {
    const html = renderIn(
      createElement(InteractiveVideoPlayer, {
        video: { provider: "file", src: "https://youtu.be/dQw4w9WgXcQ", external: true },
      })
    );
    expect(html).not.toMatch(/<video|<iframe/);
    expect(textOf(html)).toContain("Play video (loads YouTube)");
  });

  it("our own file still plays in the page", () => {
    const html = renderIn(createElement(InteractiveVideoPlayer, { video: { provider: "file", src: "/demo/sample-lesson.webm" } }));
    expect(html).toMatch(/<video[^>]*src="\/demo\/sample-lesson.webm"/);
    expect(html).not.toContain('data-testid="youtube-gate"');
  });
});

/*
 * Release 3 (D90, spec 9.3; WCAG 3.1.2): a course shown in English under
 * German or Greek marks its course text as English (ContentLangContext) —
 * the video's title and caption and its questions with their options too —
 * and leaves the player's own words in the page's language.
 */
describe("a video's text in a course shown in English under another language", () => {
  const FILE: VideoContent = {
    provider: "file",
    src: "/demo/clip.mp4",
    title: "A talk about saying no",
    caption: "Filmed at the youth centre",
    cues: [],
  };
  const inEnglish = (element: ReturnType<typeof createElement>) =>
    renderIn(createElement(ContentLangContext.Provider, { value: "en" }, element), "de");

  it("marks the title and the caption as English, and none of the player's own words", () => {
    const html = inEnglish(createElement(InteractiveVideoPlayer, { video: FILE }));
    expect(html).toMatch(/<p lang="en"[^>]*>A talk about saying no<\/p>/);
    expect(html).toMatch(/<p lang="en"[^>]*>Filmed at the youth centre<\/p>/);
    expect(html.match(/lang="en"/g)).toHaveLength(2);
  });

  it("marks a question and its options as English, and not the words around them", () => {
    const cue = { id: "c1", atSeconds: 5, question: "What would you say?", options: [{ id: "a", text: "No, thanks" }], correctOptionId: "a" };
    const html = inEnglish(createElement(QuizOverlay, { cue, onResolve: () => {} }));
    expect(html).toMatch(/<h3[^>]*lang="en"[^>]*>What would you say\?<\/h3>/);
    expect(html).toMatch(/<span lang="en"[^>]*>No, thanks<\/span>/);
    expect(textOf(html)).toContain("Kurze Frage");
    expect(html.match(/lang="en"/g)).toHaveLength(2);
  });

  it("marks nothing when the course is in the page's language", () => {
    const html = renderIn(createElement(InteractiveVideoPlayer, { video: FILE }), "de");
    expect(html).not.toContain("lang=");
  });
});

describe("subtitles (D122)", () => {
  const video: VideoContent = {
    provider: "file",
    src: "/demo/sample-lesson.webm",
    captions: ["en", "de", "el"].map((lang, i) => ({ src: `/demo/${lang}.vtt`, label: lang, lang, ...(i === 0 ? { default: true } : {}) })),
  };
  const starting = (html: string) => [...html.matchAll(/<track[^>]*>/g)].filter(([t]) => /\sdefault=/.test(t)).map(([t]) => /srcLang="(\w+)"/i.exec(t)?.[1]);

  it("start in the language of the page, with every language offered", () => {
    for (const locale of ["en", "de", "el"] as const) {
      const html = renderIn(createElement(InteractiveVideoPlayer, { video }), locale);
      expect(starting(html), locale).toEqual([locale]);
      expect(html.match(/<track/g), locale).toHaveLength(3);
    }
  });

  it("start in the course's language when there are none in the page's, and in the editor's preview in the one being edited", () => {
    const two = { ...video, captions: video.captions!.filter((c) => c.lang !== "de") };
    const inCourse = createElement(ContentLangContext.Provider, { value: "el" }, createElement(InteractiveVideoPlayer, { video: two }));
    expect(starting(renderIn(inCourse, "de"))).toEqual(["el"]);
    expect(starting(renderIn(createElement(InteractiveVideoPlayer, { video, subtitlesIn: "el" }), "en"))).toEqual(["el"]);
  });
});
