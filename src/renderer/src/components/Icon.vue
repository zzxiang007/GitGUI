<script setup lang="ts">
withDefaults(defineProps<{ name: string; size?: number; stroke?: number }>(), { size: 16, stroke: 1.6 })

const paths: Record<string, string[]> = {
  branch: [
    'M6 3v12',
    'M18 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
    'M6 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
    'M18 9a9 9 0 0 1-9 9'
  ],
  folder: [
    'M3.5 7.3A2.3 2.3 0 0 1 5.8 5h3.35c.63 0 1.22.31 1.58.82l.75 1.06c.32.45.84.72 1.38.72h5.34A2.3 2.3 0 0 1 20.5 9.9v7.4a2.3 2.3 0 0 1-2.3 2.3H5.8a2.3 2.3 0 0 1-2.3-2.3V7.3Z'
  ],
  download: ['M12 3.5v11.5', 'M7.2 10.5 12 15.3l4.8-4.8', 'M4 19.5h16'],
  'chevron-down': ['m6.5 9.5 5.5 5.5 5.5-5.5'],
  'chevron-up': ['m17.5 14.5-5.5-5.5-5.5 5.5'],
  'chevron-right': ['m9.5 6.5 5.5 5.5-5.5 5.5'],
  'arrow-up': ['M12 19V5', 'm5.5 11.5 6.5-6.5 6.5 6.5'],
  drive: [
    'M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z',
    'M2 11h20',
    'M6 15h.01',
    'M10 15h.01'
  ],
  plus: ['M5 12h14', 'M12 5v14'],
  minus: ['M5 12h14'],
  check: ['M20 6 9 17l-5-5'],
  x: ['M18 6 6 18', 'M6 6l12 12'],
  'circle-plus': ['M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Z', 'M8 12h8', 'M12 8v8'],
  'circle-minus': ['M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Z', 'M8 12h8'],
  columns: [
    'M5 3.5h14A1.5 1.5 0 0 1 20.5 5v14a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 19V5A1.5 1.5 0 0 1 5 3.5Z',
    'M12 3.5v17'
  ],
  lines: ['M4 7h16', 'M4 12h16', 'M4 17h10'],
  external: ['M15 3h6v6', 'M10 14 21 3', 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'],
  tag: [
    'M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z',
    'M7.5 7.5h.01'
  ],
  refresh: [
    'M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8',
    'M21 3v5h-5',
    'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16',
    'M8 16H3v5'
  ],
  update: [
    'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z',
    'M12 16V8.5',
    'm8.6 11.7 3.4-3.4 3.4 3.4'
  ],
  trash: ['M3 6h18', 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6', 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2'],
  merge: ['M6 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z', 'M18 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z', 'M6 21V9a9 9 0 0 0 9 9'],
  more: ['M5 12h.01', 'M12 12h.01', 'M19 12h.01'],
  'win-min': ['M4 12h16'],
  'win-max': ['M4 4h16v16H4z'],
  'win-restore': ['M8 4h12v12', 'M4 8h12v12H4z'],
  'win-close': ['M4 4l16 16', 'M20 4 4 20'],
  search: ['M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Z', 'm21 21-4.3-4.3'],
  commit: ['M3 12h6', 'M15 12h6', 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z'],
  file: [
    'M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2Z',
    'M14 2v6h6'
  ],
  trend: ['m3 17 6-6 4 4 8-8', 'M14 7h7v7'],
  compare: ['M4 9h15', 'm15 5 4 4-4 4', 'M20 15H5', 'm9-4-4 4 4 4'],
  history: ['M3 12a9 9 0 1 0 3-6.7', 'M3 4v5h5', 'M12 7.5V12l3 2']
}
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    :stroke-width="stroke"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path v-for="(d, i) in paths[name] || []" :key="i" :d="d" />
  </svg>
</template>