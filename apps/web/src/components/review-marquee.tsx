"use client";

// Customer reviews as two slowly sliding rows of cards.
// PLACEHOLDER CONTENT: these reviews are invented examples to show the layout.
// Replace them with real, approved customer quotes before the site goes live.

import { useT } from "@/i18n/client";

export type Review = { site: string; name: string; role: string; text: string; color: string };

export const PLACEHOLDER_REVIEWS: Review[] = [
  { site: "shopnorth.example", name: "Laura M.", role: "Owner", color: "bg-blue-600", text: "They found a way into our customer accounts that our own developer had missed for two years. The fix took one afternoon." },
  { site: "fitplan.example", name: "Daan K.", role: "CTO", color: "bg-emerald-600", text: "Clear report, no scary jargon. We handed it straight to our developers and closed everything in a week." },
  { site: "studioark.example", name: "Sophie V.", role: "Founder", color: "bg-violet-600", text: "I liked that I could follow the test live. It felt like having a security team on call." },
  { site: "bookly.example", name: "Ravi P.", role: "Lead developer", color: "bg-amber-500", text: "Every finding came with proof and the exact fix. No false alarms to chase." },
  { site: "greenbox.example", name: "Emma L.", role: "Operations", color: "bg-sky-600", text: "Cheaper than a traditional pentest and much faster. We now run it before every big release." },
  { site: "lumen-legal.example", name: "Tom de B.", role: "Partner", color: "bg-slate-700", text: "Our clients ask how we protect their data. Now we have a report to show them." },
];

function Card({ review }: { review: Review }) {
  // The quotes are placeholders and stay as they are; only the role label is translated.
  const t = useT("reviews.roles");
  const role = t(review.role);
  return (
    <figure className="w-[22rem] shrink-0 rounded-[2px] border border-slate-200 bg-white p-6">
      <div className="flex items-center gap-3">
        <span className={`flex h-9 w-9 items-center justify-center rounded-[2px] text-sm font-semibold text-white ${review.color}`}>
          {review.site.charAt(0).toUpperCase()}
        </span>
        <span className="text-sm font-semibold text-slate-900">{review.site}</span>
      </div>
      <blockquote className="mt-5 text-sm leading-6 text-slate-600">&ldquo;{review.text}&rdquo;</blockquote>
      <figcaption className="mt-5 text-xs text-slate-500">
        <span className="text-slate-900">{review.name}</span>, {role.startsWith("reviews.roles.") ? review.role : role}
      </figcaption>
    </figure>
  );
}

function Row({ reviews, reverse = false }: { reviews: Review[]; reverse?: boolean }) {
  const doubled = [...reviews, ...reviews];
  return (
    <div className="group relative overflow-hidden [mask-image:linear-gradient(to_right,transparent,black_8%,black_92%,transparent)]">
      <div
        className="flex w-max gap-6 group-hover:[animation-play-state:paused] motion-reduce:animate-none"
        style={{ animation: `review-slide 60s linear infinite${reverse ? " reverse" : ""}` }}
      >
        {doubled.map((review, i) => (
          <Card key={`${review.site}-${i}`} review={review} />
        ))}
      </div>
    </div>
  );
}

export function ReviewMarquee({ reviews = PLACEHOLDER_REVIEWS }: { reviews?: Review[] }) {
  const half = Math.ceil(reviews.length / 2);
  return (
    <div className="space-y-6">
      <style>{`@keyframes review-slide { from { transform: translateX(0) } to { transform: translateX(calc(-50% - 12px)) } }`}</style>
      <Row reviews={reviews.slice(0, half).concat(reviews.slice(half))} />
      <Row reviews={reviews.slice(half).concat(reviews.slice(0, half))} reverse />
    </div>
  );
}
