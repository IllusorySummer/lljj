"use client";

import { useEffect, useState } from "react";

import { EggEditor } from "@/components/admin/egg-editor";
import { ErrorBox, Loading, PageHeader } from "@/components/admin/shell";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { EggPoint, SiteSettings } from "@/lib/types";

export default function AdminEggsPage() {
  const { can } = useAuth();
  const allowed = can("egg:write");
  const [eggs, setEggs] = useState<EggPoint[] | null>(null);
  const [background, setBackground] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!allowed) return;
    let alive = true;
    api<SiteSettings>("/admin/settings")
      .then((doc) => {
        if (alive) {
          setEggs(doc.eggs);
          setBackground(doc.background_image);
        }
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : "加载失败");
      });
    return () => {
      alive = false;
    };
  }, [allowed]);

  if (!allowed) return <ErrorBox message="只有 System Admin 可以编辑背景彩蛋" />;
  if (error) return <ErrorBox message={error} />;

  return (
    <>
      <PageHeader title="背景彩蛋" />
      {eggs ? <EggEditor initialEggs={eggs} background={background} /> : <Loading />}
    </>
  );
}
