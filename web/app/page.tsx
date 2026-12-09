"use client";

import dynamic from "next/dynamic";

const MapView = dynamic(() => import("./regional-atlas"), {
  ssr: false,
  loading: () => <p className="boot">loading the map</p>,
});

export default function Page() {
  return <MapView />;
}
