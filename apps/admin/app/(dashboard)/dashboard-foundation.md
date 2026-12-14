საერთო dashboard foundation-ის გადაბარება. წყარო: `.threadrig/design/admin/design-system.tsx`, `theme.json`, `art-direction.md`, `memory.md`. Design წყარო არ შეცვლილა. არსებული ექსპორტები/props შენარჩუნებულია; ქვემოთ აღწერილია ახალი არჩევითი შესაძლებლობებიც. ექვსი ჩანართის ბარათების გადაწყობა შემდეგი workers-ის საქმეა.

**მოხმარება და props**

ყველა კომპონენტი იკითხავს კონსოლის semantic ტოკენებს. `SegmentedDashboard` უკვე ატარებს `data-dashboard` scope-ს; ცალკე preview-საც ეს scope სჭირდება. გამოიყენეთ StyleX, არა Design-ის Tailwind კლასები. `ReactNode` იღებს უკვე არსებულ i18n ტექსტებსა და API-ის ფორმატირებულ მნიშვნელობებს.

| ექსპორტი / ფაილი                                         | საბოლოო props                                                                                                                                                                                                                                                                                                                                     | გამოყენების მაგალითი                                                                                                                            |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `DashboardArt` (`Art` alias), `dashboard-art.tsx`        | `name: DashboardArtName`, `style?: CSSProperties`, `className?: string`, `fade?: boolean`                                                                                                                                                                                                                                                         | `<DashboardArt name="c-coins" fade style={{ width: 124, height: 124 }} />`                                                                      |
| `WorkArea`, `work-area.tsx`                              | `main: ReactNode`, `rail: ReactNode`                                                                                                                                                                                                                                                                                                              | `<WorkArea main={<RevenueCard />} rail={<PaymentCard />} />`                                                                                    |
| `DashboardCard`, იგივე                                   | `children: ReactNode`, `labelledBy?: string`                                                                                                                                                                                                                                                                                                      | `<DashboardCard><CardHead icon="chart" title={t('title')} /></DashboardCard>`                                                                   |
| `CardTitle`, `card-title.tsx`                            | `icon: IconName`, `children: ReactNode`, `spaced?: boolean`                                                                                                                                                                                                                                                                                       | `<CardTitle icon="chart" spaced>{t('title')}</CardTitle>`                                                                                       |
| `CardHead`, იგივე                                        | `icon: IconName`, `title: ReactNode`, `caption?: ReactNode`, `art?: DashboardArtName`, `children?: ReactNode` (კონტროლების რიგი)                                                                                                                                                                                                                  | `<CardHead icon="chart" title={t('title')} art="c-banknotes"><Filters /></CardHead>`                                                            |
| `KpiTile`, `kpi-tile.tsx`                                | `icon: IconName`, `label/value: ReactNode`, `hero?: boolean`, `hint/sparkline?: ReactNode`, `art?: DashboardArtName`                                                                                                                                                                                                                              | `<KpiTile icon="card" hero label={t('net')} value={money.format(net / 100)} art="c-terminal" />`                                                |
| `KpiStrip`, იგივე                                        | `tiles: KpiTileProps[]`, `caption?: ReactNode`; პირველი ფილა ავტომატურად `hero`                                                                                                                                                                                                                                                                   | `<KpiStrip tiles={tiles} caption={windowLabel} />`                                                                                              |
| `KpiCard`, `kpi-card.tsx`                                | არსებული `label: string`, `value/total: number`, `href?: string`, `icon?: IconName`; დამატებული `hero?: boolean`, `art?: DashboardArtName`, `sparkline?: ReactNode`                                                                                                                                                                               | `<KpiCard label={t('members')} value={active} total={total} href="/members" />`                                                                 |
| `StatRow`, `stat-row.tsx`                                | `stats: Stat[]`, `hidden?: boolean`; `Stat = {label: string, value: ReactNode, swatch?: 'up'/'stack'/'down', tone?: 'good'/'bad'}`                                                                                                                                                                                                                | `<StatRow stats={[{label: t('total'), value: total, swatch: 'up'}]} />`                                                                         |
| `ColumnChart`, `column-chart.tsx`                        | `data: ColumnDatum[]`, `formatValue(number): string`, `formatLabel(string): string`, `ariaLabel/valueName: string`; არჩევითი `negativeName/stackName/totalName/meanLabel/noDataLabel/currentLabel: string`, `maxValue/height: number`, `integer: boolean`; `ColumnDatum = {label: string, value: number/null, stack?: number, negative?: number}` | `<ColumnChart data={rows} formatValue={money} formatLabel={day} ariaLabel={t('trend')} valueName={t('sales')} meanLabel={t('average')} />`      |
| `LevelChart`, `level-chart.tsx`                          | `data: {label: string, value: number/null}[]`, `formatValue(number): string`, `formatLabel(string): string`, `ariaLabel/valueName: string`, `integer?: boolean`, `height?: number`                                                                                                                                                                | `<LevelChart data={rows} formatValue={count} formatLabel={day} ariaLabel={t('trend')} valueName={t('members')} />`                              |
| `Heatmap`, `charts.tsx`                                  | `rowLabels/colLabels: string[]`, `cells: number[][]`, `ariaLabel?: string`                                                                                                                                                                                                                                                                        | `<Heatmap rowLabels={weekdays} colLabels={hours} cells={cells} ariaLabel={t('peak')} />`                                                        |
| `Sparkline`, იგივე                                       | `values: (number/null)[]`, `height?: number` (24), `onFill?: boolean`                                                                                                                                                                                                                                                                             | `<Sparkline values={trend} onFill />`                                                                                                           |
| `SplitBar`, იგივე                                        | `parts: SplitBarPart[]`, `ariaLabel: string`; part: `{pct: number, tone: BarTone}`                                                                                                                                                                                                                                                                | `<SplitBar parts={parts} ariaLabel={paymentSummary} />`                                                                                         |
| `BarRows`, იგივე                                         | `rows: BarRow[]`, `ranked?: boolean`; row: `{name: string, value: ReactNode, sub?: ReactNode, meta?: ReactNode, parts: SplitBarPart[]}`                                                                                                                                                                                                           | `<BarRows rows={plans} ranked />`                                                                                                               |
| `Dot`, იგივე                                             | `tone: BarTone`; `BarTone = 'a'/'b'/'c'/'bad'/'mute'/'dim'`                                                                                                                                                                                                                                                                                       | `<Dot tone="a" />`                                                                                                                              |
| `DashboardSegmented<T>`, `dashboard-controls.tsx`        | `label: string`, `options: readonly {value: T, label: string}[]`, `value: T`, `onChange(T): void`, `disabled?: boolean`                                                                                                                                                                                                                           | `<DashboardSegmented label={t('granularity')} options={options} value={granularity} onChange={setGranularity} />`                               |
| `DashboardHeader`, `dashboard-header.tsx`                | უცვლელი `active: DashboardSegment`, `period: DashboardResolvedPeriod`                                                                                                                                                                                                                                                                             | `<DashboardHeader active={active} period={overview.period} />`                                                                                  |
| `SegmentTabs`, `segments/segment-tabs.tsx`               | უცვლელი `active: DashboardSegment`, `onSelect(DashboardSegment): void`                                                                                                                                                                                                                                                                            | `<SegmentTabs active={active} onSelect={select} />`                                                                                             |
| `DashboardRangeCalendar`, `dashboard-range-calendar.tsx` | `from/to/label: string`, `formatRange(from,to): string`, `onChange({start,end}): void`, `onClose(): void`                                                                                                                                                                                                                                         | `<DashboardRangeCalendar from={from} to={to} label={t('period.rangeLabel')} formatRange={formatRange} onChange={applyRange} onClose={close} />` |

`CardHead`-ის მშობელი უნდა იყოს `position: relative`; `DashboardCard` უკვე ასეთია. Art არის 76px, top 12/right 16; სათაურს ეძლევა 80px მარჯვენა სივრცე. WorkArea ≥1024px-ზე არის `2.2fr / minmax(280px,1fr)`, 16px gap. KpiStrip იყენებს 12px gap-ს, 132px მინიმალურ სიმაღლეს და პირველ ფილას მუქ გრადიენტს. არსებული strip-ის გაერთიანებული outer border/1px separators შემდგომმა workers-მა უნდა ჩაანაცვლონ `KpiStrip`-ით ან იმავე layout-ით.

Chart მნიშვნელობები მოდის უცვლელი props-ებიდან. ColumnChart-ის positive plot default არის 168px, negative ნაწილი იმავე მასშტაბით ქვემოთ ემატება; labels მხოლოდ peak/current-ზეა (current-ის bucket key შეიძლება `currentLabel`-ით მიეთითოს). LevelChart default 150px და fitted axis; null წყვეტს ხაზს. SingleBucket-ის არსებული წესი შენარჩუნებულია. Sparkline ახლა 72×24 unfilled straight micro line-ია, Design-ის fitted scale-ით; null gap და არასაკმარისი მონაცემების დამალვა შენარჩუნებულია.

**Art name → file**

ყველა მისამართს ემატება `process.env.NEXT_PUBLIC_ADMIN_BASE_PATH ?? '/admin'`, როგორც არსებულ app-settings ილუსტრაციებს. ყველა ფაილი არის `apps/admin/public/dashboard-art/`-ში. `alt=""`, `aria-hidden`. მუქ რეჟიმში `screen` blending. ღია რეჟიმში იგივე სახელის ფაილი `dashboard-art/light/`-დან: სიკაშკაშე შებრუნებულია (ტონი იგივეა, γ 2.6), ფონი გამჭვირვალეა, blending-ის გარეშე.

| Name          | File              |
| ------------- | ----------------- |
| `c-badge`     | `c-badge.png`     |
| `c-bag`       | `c-bag.png`       |
| `c-banknotes` | `c-banknotes.png` |
| `c-barbell`   | `c-barbell.png`   |
| `c-bell`      | `c-bell.png`      |
| `c-calendar`  | `c-calendar.png`  |
| `c-cardsfan`  | `c-cardsfan.png`  |
| `c-classes`   | `c-classes.png`   |
| `c-clipboard` | `c-clipboard.png` |
| `c-coins`     | `c-coins.png`     |
| `c-cone`      | `c-cone.png`      |
| `c-door`      | `c-door.png`      |
| `c-dumbbells` | `c-dumbbells.png` |
| `c-gauge`     | `c-gauge.png`     |
| `c-gloves`    | `c-gloves.png`    |
| `c-gymbag`    | `c-gymbag.png`    |
| `c-magnet`    | `c-magnet.png`    |
| `c-mappin`    | `c-mappin.png`    |
| `c-medal`     | `c-medal.png`     |
| `c-members`   | `c-members.png`   |
| `c-metronome` | `c-metronome.png` |
| `c-parcel`    | `c-parcel.png`    |
| `c-phonepay`  | `c-phonepay.png`  |
| `c-rope`      | `c-rope.png`      |
| `c-shaker`    | `c-shaker.png`    |
| `c-staff`     | `c-staff.png`     |
| `c-telescope` | `c-telescope.png` |
| `c-terminal`  | `c-terminal.png`  |
| `c-tickets`   | `c-tickets.png`   |
| `c-turnstile` | `c-turnstile.png` |
| `c-wallclock` | `c-wallclock.png` |
| `c-wallet`    | `c-wallet.png`    |
| `c-wristband` | `c-wristband.png` |

**ტოკენები და კალენდარი**

`apps/admin/app/globals.css` შეიცავს dashboard-ის ცალკე ტოკენებს: radius-card 1.25rem, radius-field 0.5rem, pop shadow; brand 100/200/300/400/600/800/900/950; ink 50/700/800/900/950; semantic lead fill/image/border/ink/muted, range fill/edge/ink და thumb. ახალი palette hex-ები მხოლოდ token source-შია. Dark dashboard scope ცვლის body/card/surface/popover/muted/border/text-primary ტოკენებს Design-ის ink-ით. Light mode იღებს არსებულ semantic ფერებს; სხვა გვერდების თემა უცვლელია. Chart series უკვე ემთხვეოდა brand-400/brand-300-ს; უარყოფითი სერია იყენებს `--alert-ink`-ს (danger-300 მუქზე). არსებული Noto Sans Georgian / JetBrains Mono font tokens შენარჩუნებულია.

ახალი ბიბლიოთეკა არ დამატებულა. Astryx DateRangeInput-ს არ ჰქონდა Design-ის month/year chooser, ამიტომ შეიქმნა საკუთარი მცირე calendar. Custom-ზე იმავე კლიკით იხსნება; მიმდინარე დიაპაზონი წერია არსებულ `period/from/to` params-ში, რათა სანამ ორი თარიღი აირჩევა ფანჯარა უცებ არ შეიცვალოს. პირველი click იწყებს, მეორე ასრულებს და ხურავს; უკუღმა არჩევა ნორმალიზდება. Caption/field ლოკალიზებულია არსებული i18n keys-ით და locale formatter-ით; day keys UTC-ია. Escape და გარეთ დაჭერა/ფოკუსი ხურავს; დასრულება/Escape ფოკუსს ველზე აბრუნებს. დღეები: arrows/Home/End/PageUp/PageDown; თვე/წლის ბადე: arrows/Home/End. Tabs და segmented control ინარჩუნებს roving keyboard semantics-ს; indicator 180ms, reduced-motion-ზე 0.

**მიღება და შეზღუდვები**

1. Artboard parity — კოდი შესრულებულია საერთო საფუძვლის ფარგლებში; `not done` (მუშა არ უშვებს აპს, ვიზუალური შედარება მშობელს დარჩა).
2. API/i18n და მონაცემები — API, schema, metrics და locale ფაილები არ შეცვლილა; `not done` (running app verification დარჩა).
3. Dark/light — scope და dark-only art შესრულებულია; `not done` (running app screenshots დარჩა).
4. Accessibility/ქცევა — URL, კლავიატურა, link-ები და null/single-bucket ქცევა შენარჩუნებულია/გაუმჯობესებულია; `not done` (ინტერაქციების რეალური შემოწმება დარჩა).
5. Colocated tests — header/sparkline assertions განახლდა და დაემატა keyboard/null/stack შემოწმებები; `not done` (დაწერილია, არ გაშვებულა).
6. Motion — dashboard-ში მხოლოდ ორი indicator, CSS reduced-motion მხარდაჭერით; `not done` (running app/reduced-motion verification დარჩა).

Design-ის მშობელი გვერდის chrome/padding და ექვსი tab-ის cards ამ worker-ის scope-ში არ გადაკეთებულა. მათთვის primitives მზადაა, მაგრამ primitives-ის ჩასმის გარეშე მთელი გვერდის parity არ დასრულდება. არსებულ ერთ-bucket fallback-სა და no-data მდგომარეობებს განზრახ ვტოვებთ. Chart-ის keyboard descendants-ის გამოსაჩენად Column/Level wrapper არის `role="group"`, არა descendant-hiding image. ამავე მიზეზით კლავიატურის შემოწმებები რეალურ chart bucket-ებზეა.

**not built.** ინსტალაცია/build/test/type-check არ შესრულებულა. შესრულდა მხოლოდ ფორმატირება და `git diff --check`. Prettier-ის საწყისი მცდელობა worktree-ის დაუყენებელ workspace resolver-ზე გაჩერდა; ფორმატირება შესრულდა იგივე პროექტის არსებული binary-ით და explicit `packages/config/prettier.config.mjs`-ით. ახალი dependency/lockfile ცვლილება არ არის.

მფლობელის ზუსტი შემოწმებები ინტეგრაციის შემდეგ, target checkout-ში:

```sh
pnpm --filter @fit/admin type-check
pnpm --filter @fit/admin test 'app/(dashboard)/dashboard-header.test.tsx' 'app/(dashboard)/charts.test.tsx' 'app/(dashboard)/foundation-charts.test.tsx' 'app/(dashboard)/segments/segment-tabs.test.tsx' 'app/(dashboard)/segments/segmented-dashboard.test.tsx'
pnpm --filter @fit/admin lint
pnpm check:tailwind-guardrail
pnpm --filter @fit/admin build
```

ექვსი tab worker-ის ინტეგრაციის შემდეგ სრული admin suite ერთხელ: `pnpm --filter @fit/admin test`. Running app: 1200px მუქი/ღია screenshot-ები + 390px overflow; custom one-click/reopen/start/end/month/year/12-year paging/Escape/outside/keyboard; query-ის შენარჩუნება tab-ებს შორის; reduced-motion; `/admin/dashboard-art/*.png` 200; null/zero/single-bucket/stack/refund API სცენარები და loading/error/branch/permission მდგომარეობები. ანგარიში არ უნდა მოინიშნოს როგორც `verified by tests only` ან `verified in the running app`, სანამ მშობელი რეალურად არ შეამოწმებს.
