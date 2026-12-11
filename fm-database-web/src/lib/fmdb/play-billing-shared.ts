/**
 * The Calm Gut Play product, shared by the phone (play-join.tsx) and the
 * server (play-billing.ts). No Node imports: this file reaches the browser.
 */

export const PLAY_PACKAGE = "com.theochretree.calmgut";
/** The one-time consumable product in Play Console → Monetise → Products. */
export const CALM_GUT_PLAY_SKU = "calm_gut_course";
/** What a Play sale is recorded at. Must match the product's INR price in Play Console. */
export const CALM_GUT_PLAY_PRICE_PAISA = 299_900;
/** Google Play's billing payment method (Digital Goods API + Payment Request). */
export const PLAY_BILLING_METHOD = "https://play.google.com/billing";
