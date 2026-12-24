"use client"

import { AnotarSheet } from "@/components/finance/anotar-sheet"
import { TransactionSheet } from "@/components/finance/transaction-sheet"
import { AddAccountSheet } from "@/components/finance/add-account-sheet"
import { ManageCategoriesSheet } from "@/components/finance/manage-categories-sheet"
import { SecuritySheet } from "@/components/finance/security-sheet"
import { CurrencyExchangeSheet } from "@/components/finance/currency-exchange-sheet"
import { useUI } from "@/components/finance/ui-context"

/** Los formularios que se abren desde cualquier pantalla. Van en su propio archivo: ver `useSheets`. */
export function Sheets() {
  const ui = useUI()
  return (
    <>
      <AnotarSheet open={ui.anotarOpen} onClose={ui.handleCloseAnotar} />
      <TransactionSheet
        open={ui.txOpen}
        onClose={ui.handleCloseTxSheet}
        transaction={ui.editingTransaction}
      />
      <AddAccountSheet
        open={ui.accountOpen}
        onClose={ui.handleCloseAccountSheet}
        account={ui.editingAccount}
      />
      <ManageCategoriesSheet
        open={ui.categoriesOpen}
        onClose={ui.handleCloseCategories}
      />
      <SecuritySheet
        open={ui.securityOpen}
        onClose={ui.handleCloseSecurity}
      />
      <CurrencyExchangeSheet
        open={ui.exchangeOpen}
        onClose={ui.handleCloseExchange}
      />
    </>
  )
}
