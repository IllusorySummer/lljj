"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { CloudDownload, Dashboard, GraphUp, Group, LogOut, Playlist, RefreshDouble, Settings, Sparks, User, Calendar } from "iconoir-react";

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { ROLE_LABELS, type PublicSettings } from "@/lib/types";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/utils";

const NAV = [
  { href: "/admin/", label: "概览", icon: Dashboard },
  { href: "/admin/songs/", label: "歌单管理", icon: Playlist },
  { href: "/admin/sync/", label: "从StarBot导入歌单", icon: CloudDownload },
  { href: "/admin/import-other/", label: "从其它导入歌单", icon: CloudDownload },
];

const ADMIN_NAV = [
  { href: "/admin/users/", label: "账号管理", icon: Group },
  { href: "/admin/settings/", label: "站点配置", icon: Settings },
];

const ANALYTICS_NAV = { href: "/admin/analytics/", label: "数据统计", icon: GraphUp };
const EGGS_NAV = { href: "/admin/eggs/", label: "背景彩蛋", icon: Sparks };
const SESSIONS_NAV = { href: "/admin/sessions/", label: "直播场次", icon: Calendar };

export default function AdminLayout({ children }: LayoutProps<"/admin">) {
  const { user, capabilities, ready, logout } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const loginPath = "/login/";
  const [siteTitle, setSiteTitle] = useState("");
  const adminTitle = siteTitle ? `${siteTitle}后台` : "歌单后台";

  useEffect(() => {
    if (ready && !user) router.replace(loginPath);
  }, [ready, user, router, loginPath]);

  useEffect(() => {
    if (!user) return;
    let active = true;
    const load = () => {
      void api<PublicSettings>("/settings")
        .then((doc) => {
          if (active) setSiteTitle(doc.title);
        })
        .catch(() => {});
    };
    const onUpdated = (event: Event) => {
      const title = (event as CustomEvent<{ title?: string }>).detail?.title;
      if (title) setSiteTitle(title);
      else load();
    };
    load();
    window.addEventListener("songlist:settings-updated", onUpdated);
    return () => {
      active = false;
      window.removeEventListener("songlist:settings-updated", onUpdated);
    };
  }, [user]);

  useEffect(() => {
    document.title = adminTitle;
  }, [pathname, adminTitle]);

  if (!ready || !user || !capabilities) {
    return (
      <div className="flex min-h-dvh items-center justify-center gap-2 bg-tint-slate text-sm text-muted-foreground">
        <RefreshDouble className="size-4 animate-spin" />
        正在校验登录状态…
      </div>
    );
  }

  const canManageUsers = capabilities.manageable_roles.length > 0;
  const canReadSettings = capabilities.permissions.includes("settings:read");
  const canReadAnalytics = capabilities.permissions.includes("analytics:read");
  const canWriteEggs = capabilities.permissions.includes("egg:write");
  const canWriteCalendar = capabilities.permissions.includes("calendar:write");

  const items = [
    NAV[0],
    NAV[1],
    ...(canWriteCalendar ? [SESSIONS_NAV] : []),
    NAV[2],
    NAV[3],
    ...(canWriteEggs ? [EGGS_NAV] : []),
    ...(canManageUsers ? [ADMIN_NAV[0]] : []),
    ...(canReadAnalytics ? [ANALYTICS_NAV] : []),
    ...(canReadSettings ? [ADMIN_NAV[1]] : []),
  ];

  return (
    <SidebarProvider>
      <Sidebar collapsible="icon">
        <SidebarHeader>
          <div className="min-w-0 px-2 py-1.5 group-data-[collapsible=icon]:hidden">
            <p className="truncate text-sm font-semibold">歌单后台</p>
          </div>
        </SidebarHeader>

        <SidebarContent>
          <SidebarGroup>
            <SidebarGroupContent>
              <SidebarMenu>
                {items.map((item) => {
                  const href = item.href;
                  const active =
                    item.href === "/admin/"
                      ? pathname === href.replace(/\/$/, "") || pathname === href
                      : pathname.startsWith(href.replace(/\/$/, ""));
                  return (
                    <SidebarMenuItem key={item.href}>
                      <SidebarMenuButton
                        isActive={active}
                        tooltip={item.label}
                        render={<Link href={href} />}
                      >
                        <item.icon className="size-4" />
                        <span>{item.label}</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>

        <SidebarFooter>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                isActive={pathname.startsWith("/admin/account/")}
                tooltip="我的账号"
                render={<Link href="/admin/account/" />}
              >
                <User className="size-4" />
                <span>我的账号</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton
                tooltip="退出登录"
                onClick={async () => {
                  await logout();
                  router.replace(loginPath);
                }}
              >
                <LogOut className="size-4" />
                <span>退出登录</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarFooter>
      </Sidebar>

      <SidebarInset>
        <header className="flex h-14 shrink-0 items-center gap-3 border-b bg-white/80 px-4 backdrop-blur">
          <SidebarTrigger />
          <div className="min-w-0 flex-1" />
          <div className="flex items-center gap-2 text-right">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{user.nickname}</p>
              <p className="truncate text-xs text-muted-foreground">
                {ROLE_LABELS[user.role]}
              </p>
            </div>
            <span
              className={cn(
                "flex size-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold text-white",
                user.is_builtin
                  ? "bg-gradient-to-br from-brand-strong to-brand"
                  : "bg-brand",
              )}
            >
              {user.nickname.slice(0, 1)}
            </span>
          </div>
        </header>

        <div className="flex-1 bg-tint-slate/40 p-4 sm:p-6">{children}</div>
      </SidebarInset>
    </SidebarProvider>
  );
}
