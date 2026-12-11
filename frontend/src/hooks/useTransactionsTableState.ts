import { useEffect, useMemo, useState, useCallback } from "react";
import type { Transaction } from "@/types";

export function useTransactionsTableState(transactions: Transaction[] | undefined) {
  const [pageSize, setPageSize] = useState(20);
  const [currentPage, setCurrentPage] = useState(0);

  const totalTransactions = transactions?.length ?? 0;
  const maxPageIndex = Math.max(Math.ceil(totalTransactions / pageSize) - 1, 0);
  const clampedPage = Math.min(currentPage, maxPageIndex);
  const totalPages = Math.max(Math.ceil(totalTransactions / pageSize), 1);

  useEffect(() => {
    if (currentPage !== clampedPage) {
      setCurrentPage(clampedPage);
    }
  }, [clampedPage, currentPage]);

  const paginatedTransactions = useMemo(() => {
    if (!transactions) {
      return [];
    }
    const startIndex = clampedPage * pageSize;
    return transactions.slice(startIndex, startIndex + pageSize);
  }, [transactions, clampedPage, pageSize]);

  const pageStart = totalTransactions === 0 ? 0 : clampedPage * pageSize + 1;
  const pageEnd =
    totalTransactions === 0
      ? 0
      : Math.min(totalTransactions, (clampedPage + 1) * pageSize);
  const isFirstPage = clampedPage === 0;
  const isLastPage = totalTransactions === 0 || clampedPage >= maxPageIndex;
  const currentPageDisplay = clampedPage + 1;
  const showingRangeLabel =
    totalTransactions === 0
      ? "Showing 0 of 0"
      : `Showing ${pageStart}-${pageEnd} of ${totalTransactions}`;
  const totalPagesDisplay = totalPages;

  const handlePreviousPage = useCallback(() => {
    setCurrentPage((page) => Math.max(page - 1, 0));
  }, []);

  // Clamp directly in the callback so paginatedTransactions never produces an
  // empty slice in the render that precedes the useEffect correction.
  const handleNextPage = useCallback(
    () => {
      setCurrentPage((page) => Math.min(page + 1, maxPageIndex));
    },
    [maxPageIndex],
  );

  const resetToFirstPage = useCallback(() => {
    setCurrentPage(0);
  }, []);

  return {
    pageSize,
    setPageSize,
    currentPage,
    resetToFirstPage,
    paginatedTransactions,
    isFirstPage,
    isLastPage,
    showingRangeLabel,
    currentPageDisplay,
    totalPagesDisplay,
    handlePreviousPage,
    handleNextPage,
  };
}
