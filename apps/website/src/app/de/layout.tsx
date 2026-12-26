import type { ReactNode } from 'react';
import { Root } from '@/components/Root.tsx';

export { rootMetadata as metadata, rootViewport as viewport } from '@/components/Root.tsx';

export default function Layout({ children }: { children: ReactNode }) {
  return <Root language="de">{children}</Root>;
}
