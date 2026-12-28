# Lane D: live data in the pages

Files: `apps/web/app/layout.tsx`, `apps/web/components/live-provider.tsx` and a client component next to it,
`apps/web/components/shell/**`, `views/{markets,levels,flow}.tsx`, `apps/web/lib/live/**`,
`packages/ui/src/kit/{call-card,trade-button}.tsx`, `apps/web/app/api/kalshi/check/**`, `packages/kalshi/src/check.ts`,
`apps/web/e2e/**`.

1. Feed `LiveProvider` from `useDesk`, `useAlerts` and `useOrders`, so the pages show live data.
2. The trade buttons never show a price the desk no longer stands behind (`no_quote`, `closing`, `just_opened`).
3. `/api/kalshi/check` asks `can()` and reads the key through the vault.
4. Browser tests in practice mode for Now, Markets, Levels and Flow, at a phone and a desktop size, with axe checks.
