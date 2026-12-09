import React, { useEffect, useState } from 'react';
import { useChartDB } from '@/hooks/use-chartdb';
import { supportsDirectConnect } from '@/lib/desktop/desktop-bridge';
import {
    getOfferedLocalIds,
    listJoinableLocalProfiles,
    type ConnectionProfile,
} from '@/lib/desktop/connection-profiles';
import { useProject } from '@/lib/desktop/project/project-store';
import { LocalConnectionsDialog } from './local-connections-dialog';

/**
 * Once per project, offers the same-type connections saved on this machine
 * that the project does not have yet.
 */
export const LocalConnectionsOffer: React.FC = () => {
    const { databaseType } = useChartDB();
    const projectId = useProject()?.project.id;
    const [candidates, setCandidates] = useState<ConnectionProfile[]>([]);
    const [open, setOpen] = useState(false);

    useEffect(() => {
        if (!projectId || !supportsDirectConnect(databaseType)) return;
        const offered = new Set(getOfferedLocalIds());
        const fresh = listJoinableLocalProfiles(databaseType).filter(
            (p) => !offered.has(p.id)
        );
        setCandidates(fresh);
        setOpen(fresh.length > 0);
    }, [projectId, databaseType]);

    if (!candidates.length) return null;
    return (
        <LocalConnectionsDialog
            open={open}
            databaseType={databaseType}
            candidates={candidates}
            onOpenChange={setOpen}
        />
    );
};
