"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

import { ImagePreviewDialog } from "@/components/public/image-preview-dialog";

import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { assetUrl } from "@/lib/api";
import type { ActivityConfig, ActivityImage } from "@/lib/types";

function ActivityText({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  const pattern = /(https?:\/\/[A-Za-z0-9._~:/?#@!$&'()*+,;=%-]*)/g;
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > cursor) parts.push(text.slice(cursor, index));
    const href = match[0];
    parts.push(
      <a
        key={`${index}-${href}`}
        href={href}
        target="_blank"
        rel="noreferrer noopener"
        className="activity-text-link"
      >
        {href}
      </a>,
    );
    cursor = index + href.length;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return <>{parts}</>;
}

export function ActivityDialog({
  activity,
  open,
  onOpenChange,
}: {
  activity: ActivityConfig | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [preview, setPreview] = useState<ActivityImage | null>(null);
  const content = activity?.content;
  const opusId = content?.opus_id;

  useEffect(() => {
    if (!open || !opusId) return;
    const timer = window.setTimeout(() => scrollRef.current?.scrollTo({ top: 0 }), 0);
    return () => window.clearTimeout(timer);
  }, [open, opusId]);

  useEffect(() => {
    if (!open) setPreview(null);
  }, [open]);

  if (!activity || !content) return null;
  const title = content.title || activity.button_text;
  const previewIndex = preview ? content.images.findIndex((image) => image.filename === preview.filename) : -1;

  return (
    <Dialog open={open} onOpenChange={(next) => {
      if (!next && preview) return;
      onOpenChange(next);
    }}>
      <DialogContent className="activity-dialog" id="activity-dialog" aria-describedby={undefined} initialFocus={titleRef}>
        <div className="activity-dialog-scroll" data-activity-scroll ref={scrollRef}>
          <DialogHeader className="activity-dialog-header">
            <DialogTitle className="activity-dialog-title" ref={titleRef} tabIndex={-1}>{title}</DialogTitle>
          </DialogHeader>
          {content.body ? (
            <div className="activity-dialog-body">
              <ActivityText text={content.body} />
            </div>
          ) : null}
          {content.images.length ? (
            <div className="activity-image-grid">
              {content.images.map((image, index) => (
                <button
                  type="button"
                  className="activity-image-cell"
                  key={image.filename}
                  aria-label={`查看第 ${index + 1} 张原图`}
                  onClick={() => setPreview(image)}
                >
                  {image.height > image.width ? <span className="activity-image-badge">长图</span> : null}
                  <img
                    src={assetUrl(image.thumb_filename || image.filename)}
                    alt={`${title} 图片 ${index + 1}`}
                    width={image.width || undefined}
                    height={image.height || undefined}
                    loading={index < 3 ? "eager" : "lazy"}
                    draggable={false}
                    style={{ objectFit: image.thumb_filename ? "fill" : "cover" }}
                  />
                </button>
              ))}
            </div>
          ) : null}
        </div>
        <DialogFooter className="activity-dialog-footer">
          <a
            href={activity.link}
            target="_blank"
            rel="noreferrer noopener"
            className="activity-dialog-link"
          >
            前往查看
          </a>
        </DialogFooter>
        <ImagePreviewDialog
          open={preview !== null}
          onOpenChange={(next) => {
            if (!next) setPreview(null);
          }}
          src={preview ? assetUrl(preview.filename) : ""}
          alt={preview ? `${title} 图片 ${previewIndex + 1}` : ""}
        />
      </DialogContent>
    </Dialog>
  );
}
