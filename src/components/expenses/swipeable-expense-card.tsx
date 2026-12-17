"use client";

import { useRef, useState, useTransition } from "react";
import { Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import type { Expense } from "@/types";
import { ExpenseCard } from "./expense-card";
import { DeleteConfirmDrawer } from "@/components/ui/delete-confirm-drawer";
import { deleteExpense } from "@/lib/actions/expenses";

interface SwipeableExpenseCardProps {
  expense: Expense;
}

const SWIPE_THRESHOLD = 80;
const MAX_SWIPE = 100;

export function SwipeableExpenseCard({ expense }: SwipeableExpenseCardProps) {
  const [isPending, startTransition] = useTransition();
  // Hidden as soon as the delete is confirmed; restored if it fails.
  const [removed, setRemoved] = useState(false);
  const [deleteDrawerOpen, setDeleteDrawerOpen] = useState(false);
  const [translateX, setTranslateX] = useState(0);
  const [isRevealed, setIsRevealed] = useState(false);
  const [error, setError] = useState("");
  const t = useTranslations("expenses");

  const touchStartX = useRef(0);
  const touchStartY = useRef(0);
  const touchStartTranslate = useRef(0);
  const isScrollingRef = useRef<boolean | null>(null);
  const [isSwiping, setIsSwiping] = useState(false);

  function handleTouchStart(e: React.TouchEvent) {
    touchStartX.current = e.touches[0].clientX;
    touchStartY.current = e.touches[0].clientY;
    touchStartTranslate.current = translateX;
    isScrollingRef.current = null;
    setIsSwiping(false);
  }

  function handleTouchMove(e: React.TouchEvent) {
    const deltaX = e.touches[0].clientX - touchStartX.current;
    const deltaY = e.touches[0].clientY - touchStartY.current;

    // Determine scroll direction on first significant move
    if (isScrollingRef.current === null) {
      if (Math.abs(deltaY) > Math.abs(deltaX) && Math.abs(deltaY) > 10) {
        isScrollingRef.current = true;
        return;
      }
      if (Math.abs(deltaX) > 10) {
        isScrollingRef.current = false;
        setIsSwiping(true);
      }
    }

    if (isScrollingRef.current) return;

    const newTranslate = Math.max(
      -MAX_SWIPE,
      Math.min(0, touchStartTranslate.current + deltaX),
    );
    setTranslateX(newTranslate);
  }

  function handleTouchEnd() {
    setIsSwiping(false);
    if (isScrollingRef.current) return;

    // Snap to revealed or closed position
    if (translateX < -SWIPE_THRESHOLD) {
      setTranslateX(-MAX_SWIPE);
      setIsRevealed(true);
    } else {
      setTranslateX(0);
      setIsRevealed(false);
    }
  }

  function closeSwipe() {
    setTranslateX(0);
    setIsRevealed(false);
  }

  function handleDelete() {
    setError("");
    setDeleteDrawerOpen(false);
    setRemoved(true);
    startTransition(async () => {
      try {
        // The action revalidates this page, which re-renders the list
        // without the expense; no separate router.refresh() round-trip.
        await deleteExpense(expense.id);
      } catch {
        setRemoved(false);
        closeSwipe();
        setError(t("deleteError"));
      }
    });
  }

  function handleDeleteClick() {
    setError("");
    setDeleteDrawerOpen(true);
  }

  function handleCardClick() {
    // If revealed, close on tap instead of navigating
    if (isRevealed) closeSwipe();
  }

  if (removed) return null;

  return (
    <>
      <div className="relative overflow-hidden rounded-xl md:hidden">
        {/* Delete action background */}
        <div
          className="bg-status-negative absolute inset-y-0 right-0 flex w-[100px] items-center justify-center rounded-r-xl transition-opacity"
          style={{ opacity: translateX === 0 ? 0 : 1 }}
        >
          <button
            onClick={handleDeleteClick}
            disabled={isPending}
            className="flex h-full w-full items-center justify-center"
            aria-label={t("deleteExpense")}
          >
            <Trash2 className="h-5 w-5 text-white" />
          </button>
        </div>

        {/* Swipeable card */}
        <div
          className="bg-bg-surface relative transition-transform ease-out"
          style={{
            transform: `translateX(${translateX}px)`,
            transitionDuration: isSwiping ? "0ms" : "150ms",
          }}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          onClick={handleCardClick}
        >
          <ExpenseCard expense={expense} />
        </div>

        <DeleteConfirmDrawer
          open={deleteDrawerOpen}
          onOpenChange={setDeleteDrawerOpen}
          onConfirm={handleDelete}
          title={t("confirmDelete")}
          isDeleting={isPending}
        />
      </div>

      {error && (
        <p
          role="alert"
          className="bg-status-negative/10 text-status-negative mx-2 mt-1 mb-2 rounded-xl px-4 py-2.5 text-sm md:hidden"
        >
          {error}
        </p>
      )}
    </>
  );
}
