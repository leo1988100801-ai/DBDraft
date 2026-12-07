import React from 'react';
import LogoLight from '@/assets/logo-light.png';
import LogoDark from '@/assets/logo-dark.png';
import { useTheme } from '@/hooks/use-theme';
import { DiagramName } from './diagram-name';
import { LastSaved } from './last-saved';
import { LanguageNav } from './language-nav/language-nav';
import { Menu } from './menu/menu';
import { ProjectStatus } from './project-status';
import { AiButton } from './ai-button';
import { useProject } from '@/lib/desktop/project/project-store';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/button/button';
import { APP_TITLE } from '@/lib/brand';
import {
    AppearanceIconButton,
    ThemeModeToggle,
} from '@/dialogs/appearance-dialog/appearance-dialog';

export interface TopNavbarProps {}

export const TopNavbar: React.FC<TopNavbarProps> = () => {
    const { effectiveTheme } = useTheme();
    const project = useProject();
    const navigate = useNavigate();

    const logo = (
        <img
            src={effectiveTheme === 'light' ? LogoLight : LogoDark}
            alt={APP_TITLE}
            className="h-5 max-w-fit"
        />
    );

    return (
        <nav className="flex flex-col justify-between border-b px-3 md:h-12 md:flex-row md:items-center md:px-4">
            <div className="flex flex-1 flex-col justify-between gap-x-1 md:flex-row md:justify-normal">
                <div className="flex items-center justify-between pt-[8px] font-primary md:py-[10px]">
                    {project ? (
                        <div className="flex items-center gap-2">
                            <Button
                                type="button"
                                variant="outline"
                                className="h-7 gap-1 px-2 text-xs"
                                onClick={() => navigate('/')}
                                data-testid="back-to-projects"
                            >
                                <ArrowLeft className="size-3.5" />
                                返回项目列表
                            </Button>
                            <button
                                type="button"
                                title="返回项目列表"
                                className="cursor-pointer"
                                onClick={() => navigate('/')}
                            >
                                {logo}
                            </button>
                        </div>
                    ) : (
                        logo
                    )}
                </div>
                <Menu />
            </div>
            <DiagramName />
            <div className="hidden flex-1 items-center justify-end gap-2 sm:flex">
                {project ? <ProjectStatus /> : <LastSaved />}
                <AiButton />
                <ThemeModeToggle />
                <AppearanceIconButton />
                <LanguageNav />
            </div>
        </nav>
    );
};
