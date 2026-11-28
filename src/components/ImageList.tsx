import {
  ApiIcon,
  AppleIcon,
  ChartLineData01Icon,
  DiscordIcon,
  Mic01Icon,
  SlackIcon,
  TelegramIcon,
  WhatsappIcon,
} from "@theexperiencecompany/gaia-icons/solid-rounded";
import type { ComponentType } from "react";
import { formatBytes, IMAGE_STATE_LABEL, imageState } from "../lib/images.ts";
import { formatClock, ms } from "../lib/time.ts";
import type { ImageBuild, ImageKind, LiveImage, Registry } from "../model.ts";
import "./ImageList.css";

const ICON: Record<ImageKind, ComponentType<{ size?: number }>> = {
  api: ApiIcon,
  voice: Mic01Icon,
  discord: DiscordIcon,
  slack: SlackIcon,
  telegram: TelegramIcon,
  whatsapp: WhatsappIcon,
  imessage: AppleIcon,
  grafana: ChartLineData01Icon,
};

/** A tag the way people say it: the release tag as is, a commit sha cut to seven characters. */
const shortTag = (tag: string) => (/^[0-9a-f]{40}$/.test(tag) ? tag.slice(0, 7) : tag);

function ImageIcon({ kind }: { kind: ImageKind }) {
  const Icon = ICON[kind];
  return (
    <span className="image-icon">
      <Icon size={14} />
    </span>
  );
}

/** The images one master commit built: tag, when, how big, and whether production runs it now. */
export function BuiltImages({ builds, registry }: { builds: ImageBuild[]; registry: Registry }) {
  return (
    <div className="image-list">
      {builds.map((b) => {
        const state = imageState(b, registry);
        return (
          <div key={b.repo} className="image-row">
            <ImageIcon kind={b.kind} />
            <span className="image-name">{b.label}</span>
            <span className="image-tag num">{shortTag(b.tag)}</span>
            <span className="image-meta num">
              {b.createdAt ? `built ${formatClock(ms(b.createdAt))}` : ""}
              {b.sizeBytes ? ` · ${formatBytes(b.sizeBytes)}` : ""}
            </span>
            <span className={`image-state s-${state}`}>{IMAGE_STATE_LABEL[state]}</span>
          </div>
        );
      })}
    </div>
  );
}

/** What production runs right now, image by image. */
export function LiveImages({ live }: { live: LiveImage[] }) {
  return (
    <div className="image-list">
      {live.map((l) => (
        <div key={l.repo} className="image-row">
          <ImageIcon kind={l.kind} />
          <span className="image-name">{l.label}</span>
          <span className="image-tag num">{l.tag ? shortTag(l.tag) : "built before the window"}</span>
          <span className="image-meta" />
          <span className="image-state s-live">live</span>
        </div>
      ))}
    </div>
  );
}
