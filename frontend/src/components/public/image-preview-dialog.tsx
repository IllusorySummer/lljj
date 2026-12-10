"use client";

import { useMemo } from "react";
import { Xmark, ZoomIn, ZoomOut } from "iconoir-react";
import Lightbox from "yet-another-react-lightbox";
import Zoom from "yet-another-react-lightbox/plugins/zoom";
import "yet-another-react-lightbox/styles.css";

const plugins = [Zoom];

export function ImagePreviewDialog({
  open,
  onOpenChange,
  src,
  alt,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  src: string;
  alt: string;
}) {
  const slides = useMemo(() => src ? [{ src, alt }] : [], [src, alt]);

  return (
    <Lightbox
      open={open && Boolean(src)}
      close={() => onOpenChange(false)}
      index={0}
      slides={slides}
      plugins={plugins}
      carousel={{ finite: true, padding: 0, imageFit: "contain" }}
      controller={{ closeOnBackdropClick: true }}
      zoom={{ scrollToZoom: true }}
      styles={{ container: { backgroundColor: "rgba(0, 0, 0, 0.75)" } }}
      labels={{
        Close: "关闭预览",
        "Zoom in": "放大图片",
        "Zoom out": "缩小图片",
      }}
      render={{
        buttonPrev: () => null,
        buttonNext: () => null,
        iconClose: () => <Xmark aria-hidden="true" />,
        iconZoomIn: () => <ZoomIn aria-hidden="true" />,
        iconZoomOut: () => <ZoomOut aria-hidden="true" />,
      }}
    />
  );
}
