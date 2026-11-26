import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/authOptions";
import { redirect } from "next/navigation";
import Login from "@/components/Login";
import { pageMetadata } from "../siteConfig";

export const metadata = pageMetadata({
  title: "Sign in",
  description:
    "Sign in to Money Nest securely with your Google account.",
  path: "/login",
});

export default async function LoginPage() {
  const session = await getServerSession(authOptions);
  if (session) {
    redirect("/dashboard");
  }
  return (
    <div>
      <Login />
    </div>
  );
}