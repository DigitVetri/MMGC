// Owner: 3a track E.
/**
 * NOT MMGC's wording. The developers wrote these as placeholders: the receipt's acknowledgement sentence and the
 * signature captions of all three documents. Confirm with MMGC (open question in g-integration-notes.md). Until
 * `confirmedByMmgc` is true, every page of every document prints `draftNote` above the footer.
 */
export const PLACEHOLDER_WORDING = {
  confirmedByMmgc: false,
  draftNote: 'DRAFT wording: the acknowledgement and signature captions on this document are placeholders until MMGC confirms them.',
  receiptAcknowledgement: (loanNo: string) => `Received the amount above as the loan amount of loan ${loanNo}.`,
  signatures: {
    agreement: (borrower: string, companyLegalName: string) => [`Borrower: ${borrower}`, `For ${companyLegalName}`],
    slip: (appraiser: string, customer: string) => [`Appraiser: ${appraiser}`, `Customer: ${customer}`],
    receipt: (customer: string, preparedBy: string, checkedBy: string) =>
      [`Customer: ${customer}`, `Prepared by: ${preparedBy}`, `Checked by: ${checkedBy}`],
  },
} as const;
