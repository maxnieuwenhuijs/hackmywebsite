import { RichText } from "@/components/guides/rich-text";
import type { GuidePicture } from "@/lib/guide-content";

// A screen in a guide, with its caption. A window as narrow as a phone gets the screen the way a
// phone shows it, so the words in the picture stay readable. Both pictures carry their size, so
// the page does not jump when one loads, and they load when the reader gets near them.
//
// `inStep` is for a screen inside a numbered step: on a narrow window it runs from edge to edge of
// the step's card (which has 20px of padding), again to keep the picture as large as it can be.
export function GuideFigure({ picture, inStep = false }: { picture: GuidePicture; inStep?: boolean }) {
  return (
    <figure
      className={`overflow-hidden border-slate-200 bg-slate-50 ${
        inStep ? "-mx-5 mt-4 border-y sm:mx-0 sm:rounded-[2px] sm:border" : "mt-6 rounded-[2px] border"
      }`}
    >
      <picture>
        {picture.narrow ? (
          <source media="(max-width: 639px)" srcSet={picture.narrow.src} width={picture.narrow.width} height={picture.narrow.height} />
        ) : null}
        <img
          src={picture.wide.src}
          width={picture.wide.width}
          height={picture.wide.height}
          alt={picture.alt}
          loading="lazy"
          decoding="async"
          className="block h-auto w-full"
        />
      </picture>
      <figcaption className="border-t border-slate-200 bg-white px-4 py-2.5 text-xs leading-5 text-slate-500">
        <RichText text={picture.caption} />
      </figcaption>
    </figure>
  );
}
