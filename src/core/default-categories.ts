import type { CategoryDefinition } from "./model";

/** The categories a new ledger starts with, which the user can then change. */
export const defaultCategories = (): Record<string, CategoryDefinition> => ({
  "expense:rent": { direction: "expense", name: "Rent", icon: "🏠", color: "#7561a1", spendingGroup: "essential" },
  "expense:groceries": { direction: "expense", name: "Groceries / supermarket", icon: "🛒", color: "#43794a", spendingGroup: "essential" },
  "expense:gifts": { direction: "expense", name: "Gifts", icon: "🎁", color: "#a45070", spendingGroup: "non-essential" },
  "expense:transport": { direction: "expense", name: "Transport", icon: "🚆", color: "#386c9b", spendingGroup: "essential" },
  "expense:fuel": { direction: "expense", name: "Fuel", icon: "⛽", color: "#4d5fa0", spendingGroup: "essential" },
  "expense:phone": { direction: "expense", name: "Phone", icon: "📱", color: "#397b81", spendingGroup: "essential" },
  "expense:subscriptions": { direction: "expense", name: "Other subscriptions", icon: "🔁", color: "#6756a1", spendingGroup: "non-essential" },
  "expense:parties": { direction: "expense", name: "Going out / parties", icon: "🎉", color: "#a14b76", spendingGroup: "non-essential" },
  "expense:eating-out": { direction: "expense", name: "Eating out", icon: "🍴", color: "#a85a28", spendingGroup: "non-essential" },
  "expense:investments": { direction: "expense", name: "Investments", icon: "📈", color: "#347668", spendingGroup: "non-essential" },
  "expense:holidays": { direction: "expense", name: "Holidays", icon: "🧳", color: "#368297", spendingGroup: "non-essential" },
  "expense:sports": { direction: "expense", name: "Sports", icon: "⚽", color: "#628235", spendingGroup: "non-essential" },
  "expense:insurance": { direction: "expense", name: "Insurance", icon: "🛡️", color: "#5b6b86", spendingGroup: "essential" },
  "expense:medical": { direction: "expense", name: "Medical", icon: "🩺", color: "#a74d53", spendingGroup: "essential" },
  "expense:shopping": { direction: "expense", name: "Shopping", icon: "🛍️", color: "#986137", spendingGroup: "non-essential" },
  "expense:fees": { direction: "expense", name: "Bank fees", icon: "🏦", color: "#746951", spendingGroup: "essential" },
  "expense:cash": { direction: "expense", name: "Cash withdrawals", icon: "💵", color: "#75764c", spendingGroup: "non-essential" },
  "expense:essential-other": { direction: "expense", name: "Other essentials", icon: "•", color: "#697681", spendingGroup: "essential" },
  "expense:other": { direction: "expense", name: "Other", icon: "•", color: "#697681", spendingGroup: "non-essential" },
  "income:salary": { direction: "income", name: "Salary", icon: "💼", color: "#33724c" },
  "income:personal-refunds": { direction: "income", name: "Personal refunds", icon: "↩️", color: "#537695" },
  "income:commercial-refund": { direction: "income", name: "Commercial refund", icon: "🧾", color: "#457d77" },
  "income:other": { direction: "income", name: "Other", icon: "•", color: "#697681" },
});
