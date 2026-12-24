"use client";
import dynamic from "next/dynamic";
const FloodApp = dynamic(() => import("@/components/FloodApp"), { ssr: false, loading: () => <div className="h-screen grid place-items-center text-slate-400">Loading Karachi…</div> });
export default function Page() { return <FloodApp />; }
