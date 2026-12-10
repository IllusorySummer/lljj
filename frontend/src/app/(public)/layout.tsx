import "@/app/vsg.css";
import "@/app/vsg-custom.css";

export default function PublicLayout({ children }: LayoutProps<"/">) {
  return <div id="app">{children}</div>;
}
