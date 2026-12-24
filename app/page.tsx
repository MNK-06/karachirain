"use client";
import dynamic from "next/dynamic";
const FloodApp = dynamic(() => import("@/components/FloodApp"), { ssr: false, loading: () => <div className="h-screen grid place-items-center text-dim">Loading Karachi Rain</div> });
export default function Page() { return <FloodApp />; }
