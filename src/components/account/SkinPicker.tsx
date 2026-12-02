'use client'

import { ACCOUNT_SKINS, type AccountSkin } from '@/lib/account-skins'
import { useAccountSkin } from './AccountSkinProvider'

/**
 * The swatch row in the account sidebar. Every colour here is inline rather
 * than a Tailwind class on purpose: the skin stylesheet repaints grey/white
 * utilities inside the account area, which would flatten the swatches into
 * whatever skin is currently on.
 */
/** A team theme's logo on that theme's own card colour, filling its picker
 *  button. It covers the livery swatch backgrounds in account-skin-*.css
 *  (those stay for skins with no logo). Each logo file is made for its theme's
 *  card colour — light ink on dark themes — so there is no white tile. Inline
 *  styles only, for the same reason as the swatches. */
export function SkinLogo({ skin, radius }: { skin: AccountSkin; radius: number }) {
  if (!skin.logo) return null
  return (
    <span
      aria-hidden
      style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 2, background: skin.colors.surface, borderRadius: radius }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={skin.logo} alt="" draggable={false} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', display: 'block' }} />
    </span>
  )
}

/** Top of the account sidebar card on a team theme: livery band, the team
 *  logo on the card itself (no white panel), then a thinner band under it. Bleeds over the card's p-4
 *  padding so the band runs edge to edge. Nothing on themes without a logo. */
export function SkinBanner() {
  const { skin } = useAccountSkin()
  if (!skin.logo || !skin.stripe) return null
  return (
    <div aria-hidden style={{ margin: '-1rem -1rem 1rem', borderRadius: '0.5rem 0.5rem 0 0', overflow: 'hidden' }}>
      <div style={{ height: 12, background: skin.stripe }} />
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: 76, padding: '8px 16px' }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={skin.logo} alt="" draggable={false} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', display: 'block' }} />
      </div>
      <div style={{ height: 8, background: skin.stripe }} />
    </div>
  )
}

export function SkinPicker() {
  const { skinId, skin, setSkinId } = useAccountSkin()

  return (
    <div className="mt-4 pt-4" style={{ borderTop: `1px solid ${skin.colors.border}` }}>
      <div className="flex items-baseline justify-between px-2 mb-2">
        <span
          className="text-[11px] font-semibold uppercase tracking-wide"
          style={{ color: skin.colors.faint }}
        >
          Theme
        </span>
        <span className="text-xs font-medium" style={{ color: skin.colors.muted }}>
          {skin.name}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2 px-2">
        {ACCOUNT_SKINS.map((s) => {
          const selected = s.id === skinId
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => setSkinId(s.id)}
              title={`${s.name} — ${s.blurb}`}
              aria-label={`${s.name} theme`}
              aria-pressed={selected}
              className="relative overflow-hidden transition-transform hover:scale-110"
              style={{
                width: s.logo ? 52 : 32,
                height: 32,
                borderRadius: s.logo ? 8 : 9999,
                padding: 0,
                background: `linear-gradient(135deg, ${s.colors.surface} 0 50%, ${s.colors.accent} 50% 100%)`,
                border: `1px solid ${s.colors.border}`,
                boxShadow: selected
                  ? `0 0 0 2px ${skin.colors.surface}, 0 0 0 4px ${s.colors.accent}`
                  : 'none',
              }}
            >
              <SkinLogo skin={s} radius={8} />
            </button>
          )
        })}
      </div>

      <p className="text-[11px] mt-2 px-2 leading-snug" style={{ color: skin.colors.faint }}>
        {skin.blurb}
      </p>
    </div>
  )
}
