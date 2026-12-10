"use client";

import { useRef, useState } from "react";
import { MediaImage, RefreshDouble, Trash, Upload } from "iconoir-react";
import { toast } from "sonner";

import { api, assetUrl } from "@/lib/api";
import { MAX_UPLOAD_BYTES, UPLOAD_ACCEPT, UPLOAD_TYPES } from "@/lib/eggs";

export async function uploadEggImage(file: File): Promise<string> {
  const form = new FormData();
  form.append("file", file);
  const result = await api<{ filename: string }>("/admin/settings/eggs/upload", {
    method: "POST",
    body: form,
  });
  return result.filename;
}

export function EggImageField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  const pick = async (file: File | undefined) => {
    if (!file || busy) return;
    if (!UPLOAD_TYPES.includes(file.type)) {
      toast.error("只支持 PNG / JPEG / WebP 图片");
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      toast.error("图片不能超过 2MB");
      return;
    }

    setBusy(true);
    try {
      onChange(await uploadEggImage(file));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "上传失败");
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <div className="flex items-center gap-2">
        {value ? (
          <img
            src={assetUrl(value)}
            alt=""
            className="h-14 w-24 shrink-0 rounded-lg border border-border bg-tint-slate object-cover"
          />
        ) : (
          <span className="flex h-14 w-24 shrink-0 items-center justify-center rounded-lg border border-dashed border-border text-muted-foreground">
            <MediaImage className="size-4" aria-hidden="true" />
          </span>
        )}

        <div className="flex flex-col gap-1">
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={busy}
            className="flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs transition-colors hover:bg-muted disabled:opacity-50"
          >
            {busy ? (
              <RefreshDouble className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Upload className="size-3.5" aria-hidden="true" />
            )}
            {busy ? "上传中" : value ? "换一张" : "上传图片"}
          </button>

          {value ? (
            <button
              type="button"
              onClick={() => onChange("")}
              className="flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs transition-colors hover:bg-tint-rose"
            >
              <Trash className="size-3.5" aria-hidden="true" />
              清除
            </button>
          ) : null}
        </div>
      </div>

      <input
        ref={inputRef}
        type="file"
        accept={UPLOAD_ACCEPT}
        className="hidden"
        onChange={(event) => void pick(event.target.files?.[0])}
      />
    </div>
  );
}
