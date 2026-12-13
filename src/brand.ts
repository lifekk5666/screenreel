// ScreenReel default brand (Atelier Editorial palette: ivory canvas, deep ink,
// burnt sienna accent). Root.tsx imports this first so tokens are set before
// any scene evaluates. Edit freely.
import { applyBrand } from "@openvidstudio/core";

applyBrand({
  color: {
    // dark stage -> Atelier ink (panel stays dark so light text pairs with it)
    bg0: "#1c1917",
    bg1: "#292524",
    panel: "#1c1917",
    panelBorder: "#44403c",
    textPrimary: "#faf8f3",
    textSecondary: "#a8a29e",
    // accents -> burnt sienna
    accent: "#c2410c",
    accentAlt: "#ea580c",
    success: "#15803d",
    warn: "#b45309",
    danger: "#b91c1c",
    // light scenes -> Atelier ivory
    lightBg: "#faf8f3",
    lightCard: "#ffffff",
    lightShadow: "rgba(28,25,23,0.12)",
  },
  font: {
    ui: "Manrope",
    mono: "JetBrains Mono",
  },
});
