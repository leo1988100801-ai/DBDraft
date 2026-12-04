import type { DesktopBridge } from '@/lib/desktop/desktop-bridge';

declare global {
    interface Window {
        env?: Record<string, string>;
        chartdbDesktop?: DesktopBridge;
    }
}
export {};
