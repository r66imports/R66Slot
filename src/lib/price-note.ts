/** Price note printed at the bottom of every Quote and Invoice (user, 31 Dec 2026). Not on Sales Orders. */
export const PRICE_NOTE =
  'Items are quoted at estimated retail prices based on the rate of exchange. Prices may vary slightly once the items have landed in South Africa, and the final price will be shown on the final invoice.'

export const hasPriceNote = (docType: string) => docType === 'quote' || docType === 'invoice'
