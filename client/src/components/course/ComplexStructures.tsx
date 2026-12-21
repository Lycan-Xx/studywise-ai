import { useMemo, useRef, useState } from 'react';
import { MathText } from '@/components/MathText';
import { Button } from '../ui/button';
import { arrangements, dOrbitals, findComplexes, type Arrangement, type Complex, type Vec } from '@/lib/chemistry/complex';

/** Rotatable drawing: a plain 3D projection, no 3D library */
function Model({ metal, arrangement }: { metal: string; arrangement: Arrangement }) {
  const [angle, setAngle] = useState({ x: -0.35, y: 0.6 });
  const last = useRef<{ x: number; y: number } | null>(null);

  const project = ([x, y, z]: Vec) => {
    const x1 = x * Math.cos(angle.y) + z * Math.sin(angle.y);
    const z1 = z * Math.cos(angle.y) - x * Math.sin(angle.y);
    const y1 = y * Math.cos(angle.x) - z1 * Math.sin(angle.x);
    const z2 = y * Math.sin(angle.x) + z1 * Math.cos(angle.x);
    return { x: 120 + x1 * 80, y: 120 - y1 * 80, z: z2 };
  };
  const points = arrangement.sites.map((s) => ({ ...project(s.at), ligand: s.ligand }));
  const order = points.map((_, i) => i).sort((a, b) => points[a].z - points[b].z);

  const atom = (i: number) => (
    <g key={i}>
      <line x1={120} y1={120} x2={points[i].x} y2={points[i].y} stroke="currentColor" strokeWidth={points[i].z < 0 ? 1.5 : 3} opacity={0.5} />
      <circle cx={points[i].x} cy={points[i].y} r={17} className="fill-white stroke-primary" strokeWidth={1.5} />
      <text x={points[i].x} y={points[i].y} textAnchor="middle" dominantBaseline="central" fontSize={11} className="fill-studywise-gray-900">
        {points[i].ligand}
      </text>
    </g>
  );

  return (
    <svg
      viewBox="0 0 240 240"
      className="mx-auto w-full max-w-[16rem] cursor-grab touch-none select-none text-studywise-gray-500"
      role="img"
      aria-label={`${metal} with ${arrangement.sites.map((s) => s.ligand).join(', ')}, ${arrangement.name}. Drag to rotate.`}
      onPointerDown={(e) => {
        last.current = { x: e.clientX, y: e.clientY };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!last.current) return;
        const dx = e.clientX - last.current.x;
        const dy = e.clientY - last.current.y;
        last.current = { x: e.clientX, y: e.clientY };
        setAngle((a) => ({ x: a.x + dy * 0.01, y: a.y + dx * 0.01 }));
      }}
      onPointerUp={() => (last.current = null)}
    >
      {order.filter((i) => points[i].z < 0).map(atom)}
      {arrangement.chelates.map(([a, b]) => (
        <path
          key={`${a}-${b}`}
          d={`M ${points[a].x} ${points[a].y} Q ${(points[a].x + points[b].x) * 0.85 - 84} ${(points[a].y + points[b].y) * 0.85 - 84} ${points[b].x} ${points[b].y}`}
          fill="none"
          className="stroke-primary"
          strokeWidth={2}
          strokeDasharray="4 3"
        />
      ))}
      <circle cx={120} cy={120} r={20} className="fill-primary" />
      <text x={120} y={120} textAnchor="middle" dominantBaseline="central" fontSize={13} fontWeight={600} fill="white">
        {metal}
      </text>
      {order.filter((i) => points[i].z >= 0).map(atom)}
    </svg>
  );
}

function Card({ complex }: { complex: Complex }) {
  const options = useMemo(() => arrangements(complex), [complex]);
  const [index, setIndex] = useState(0);
  const orbitals = dOrbitals(complex.metal, complex.oxidation);

  return (
    <div className="rounded-xl border border-studywise-gray-200 bg-white p-4">
      <p className="text-center font-semibold text-studywise-gray-900">
        <MathText>{`$\\ce{${complex.label}}$`}</MathText>
      </p>
      <p className="mt-1 text-center text-xs text-studywise-gray-500">
        {complex.geometry} · coordination number {complex.coordination} · {complex.metal} oxidation state {complex.oxidation > 0 ? '+' : ''}
        {complex.oxidation}
      </p>
      <Model metal={complex.metal} arrangement={options[index] ?? options[0]} />
      {options.length > 1 && (
        <div className="flex justify-center gap-2">
          {options.map((o, i) => (
            <Button key={o.name} size="sm" variant={i === index ? 'default' : 'outline'} onClick={() => setIndex(i)}>
              {o.name}
            </Button>
          ))}
        </div>
      )}
      {orbitals && (
        <div className="mt-3 text-center">
          <p className="text-xs text-studywise-gray-500">Free ion: 3d{orbitals.d} (before the ligands split the orbitals)</p>
          <div className="mt-1 inline-flex">
            {orbitals.boxes.map((n, i) => (
              <span key={i} className="flex h-8 w-8 items-center justify-center border border-studywise-gray-300 text-sm">
                {n === 2 ? '↑↓' : n === 1 ? '↑' : ''}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function ComplexStructures({ text }: { text: string }) {
  const complexes = useMemo(() => findComplexes(text), [text]);
  const [shown, setShown] = useState(4);
  if (!complexes.length) return null;
  return (
    <section className="mb-12" aria-label="Structures">
      <h2 className="text-lg font-semibold text-studywise-gray-900">Structures in this module</h2>
      <p className="mb-3 text-xs text-studywise-gray-500">
        Drag to rotate. Shapes follow the usual textbook rules; dashed curves are one bidentate ligand.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        {complexes.slice(0, shown).map((c) => (
          <Card key={c.label} complex={c} />
        ))}
      </div>
      {complexes.length > shown && (
        <Button variant="ghost" size="sm" className="mt-2" onClick={() => setShown(complexes.length)}>
          Show all {complexes.length}
        </Button>
      )}
    </section>
  );
}
