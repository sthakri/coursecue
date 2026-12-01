import Image from "next/image";

export default function BrandMark({ size = 32 }: { size?: number }) {
  return <Image src="/icons/icon.svg" alt="" width={size} height={size} loading="eager" className="shrink-0 rounded-sm ring-1 ring-current/25" />;
}
