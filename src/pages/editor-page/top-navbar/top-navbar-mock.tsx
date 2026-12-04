import React from 'react';

import LogoLight from '@/assets/logo-light.png';
import LogoDark from '@/assets/logo-dark.png';
import { useTheme } from '@/hooks/use-theme';
import { APP_TITLE } from '@/lib/brand';

export const TopNavbarMock: React.FC = () => {
    const { effectiveTheme } = useTheme();
    return (
        <nav className="flex h-[105px] flex-col justify-between border-b px-3 md:h-12 md:flex-row md:items-center md:px-4">
            <div className="flex flex-1 flex-col justify-between gap-x-1 md:flex-row md:justify-normal">
                <div className="flex items-center justify-between pt-[8px] font-primary md:py-[10px]">
                    <img
                        src={effectiveTheme === 'light' ? LogoLight : LogoDark}
                        alt={APP_TITLE}
                        className="h-5 max-w-fit"
                    />
                </div>
            </div>
        </nav>
    );
};
