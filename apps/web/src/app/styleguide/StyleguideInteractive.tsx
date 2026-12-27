'use client';

import { useState } from 'react';
import {
  Button,
  DataTable,
  Input,
  OutcomeChip,
  SectionHeader,
  Tabs,
  Textarea,
  type DataTableColumn,
  type TabItem,
} from '@/components/ui';

interface SpecimenBatter {
  id: string;
  name: string;
  status: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  sr: string;
}

const SPECIMEN_TABS: readonly TabItem[] = [
  { id: 'live', label: 'Ball-by-ball', count: 24 },
  { id: 'scorecard', label: 'Scorecard' },
  { id: 'predict', label: 'Predictions' },
  { id: 'chat', label: 'Fan chat', count: 12 },
  { id: 'ask', label: 'Ask match' },
];

const SPECIMEN_ROWS: readonly SpecimenBatter[] = [
  {
    id: 'b1',
    name: 'A. Kulkarni *',
    status: 'not out',
    runs: 34,
    balls: 22,
    fours: 4,
    sixes: 1,
    sr: '154.55',
  },
  {
    id: 'b2',
    name: 'R. Nair',
    status: 'b Shetty',
    runs: 18,
    balls: 15,
    fours: 2,
    sixes: 0,
    sr: '120.00',
  },
  {
    id: 'b3',
    name: 'V. Deshmukh',
    status: 'not out',
    runs: 9,
    balls: 5,
    fours: 1,
    sixes: 0,
    sr: '180.00',
  },
];

const BATTER_COLUMNS: readonly DataTableColumn<SpecimenBatter>[] = [
  {
    key: 'batter',
    header: 'Batter',
    render: (row) => (
      <div>
        <div style={{ fontWeight: 600 }}>{row.name}</div>
        <div style={{ fontSize: '12px', color: 'var(--ink-secondary)' }}>{row.status}</div>
      </div>
    ),
  },
  { key: 'runs', header: 'R', align: 'right', render: (row) => row.runs },
  { key: 'balls', header: 'B', align: 'right', render: (row) => row.balls },
  { key: 'fours', header: '4s', align: 'right', render: (row) => row.fours },
  { key: 'sixes', header: '6s', align: 'right', render: (row) => row.sixes },
  { key: 'sr', header: 'SR', align: 'right', render: (row) => row.sr },
];

export function StyleguideInteractive() {
  const [activeTab, setActiveTab] = useState<string>('live');
  const [sampleInput, setSampleInput] = useState<string>('');

  return (
    <div className="sg-stack">
      <section className="sg-group" aria-label="Interactive tabs">
        <SectionHeader
          title="Tabs (Keyboard Accessible)"
          meta="ArrowLeft / ArrowRight / Home / End"
        />
        <div className="kb-panel">
          <Tabs
            items={SPECIMEN_TABS}
            activeId={activeTab}
            onChange={setActiveTab}
            ariaLabel="Styleguide match view tabs"
          />
          <div
            id={`panel-${activeTab}`}
            role="tabpanel"
            aria-labelledby={`tab-${activeTab}`}
            style={{ paddingTop: 'var(--space-4)', color: 'var(--ink-secondary)' }}
          >
            Active panel: <span className="font-mono">{activeTab}</span>
          </div>
        </div>
      </section>

      <section className="sg-group" aria-label="Inputs and validation">
        <SectionHeader title="Inputs & Validation" meta="radius 2px / 1px border" />
        <div className="sg-form-grid">
          <Input
            id="sg-email"
            label="Email address"
            type="email"
            placeholder="fan@example.com"
            value={sampleInput}
            onChange={(event) => {
              setSampleInput(event.target.value);
            }}
            hint="Used for login and signup requests."
          />
          <Input
            id="sg-password-err"
            label="Password"
            type="password"
            defaultValue="short"
            error="Minimum 8 characters required."
          />
        </div>
        <Textarea
          id="sg-ask"
          label="Ask the match"
          placeholder="Who is the top scorer?"
          hint="Answers are computed strictly from stored match data."
        />
        <div className="sg-row">
          <Button variant="primary" size="md">
            Submit
          </Button>
          <Button variant="secondary" size="md">
            Cancel
          </Button>
          <Button variant="danger" size="sm">
            Delete
          </Button>
          <Button variant="ghost" size="sm">
            Reset
          </Button>
        </div>
      </section>

      <section className="sg-group" aria-label="Scorecard table specimen">
        <SectionHeader
          title="Scorecard Table (Static Specimen)"
          meta="IBM Plex Mono / tabular-nums"
        />
        <DataTable
          caption="Specimen batting table showing alignment and hairline rules"
          columns={BATTER_COLUMNS}
          rows={SPECIMEN_ROWS}
          getRowKey={(row) => row.id}
        />
        <div className="sg-row" role="group" aria-label="Sample current over deliveries">
          <span className="kb-stat-label" style={{ marginRight: 'var(--space-2)' }}>
            This over
          </span>
          {['1', '0', '4', 'WD', '6', 'W'].map((chip, idx) => (
            <OutcomeChip key={`${chip}-${String(idx)}`} label={chip} />
          ))}
        </div>
      </section>
    </div>
  );
}
