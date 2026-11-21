import { readFileSync, writeFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import type { MenuItem } from "./types.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const menuPath = resolve(__dirname, "../data/menu.json");

let menuItems: MenuItem[] = [];

export function loadMenu(): void {
  menuItems = JSON.parse(readFileSync(menuPath, "utf-8"));
}

export function getMenuItems(category?: string): MenuItem[] {
  const available = menuItems.filter((i) => i.available);
  if (category) {
    return available.filter(
      (i) => i.category.toLowerCase() === category.toLowerCase()
    );
  }
  return available;
}

export function getAllMenuItems(): MenuItem[] {
  return menuItems;
}

export function findItem(itemId: string): MenuItem | undefined {
  return menuItems.find((i) => i.id === itemId);
}

export function getCategories(): string[] {
  return [...new Set(menuItems.filter((i) => i.available).map((i) => i.category))];
}

export function toggleItemAvailability(itemId: string, available: boolean): MenuItem | undefined {
  const item = menuItems.find((i) => i.id === itemId);
  if (!item) return undefined;
  item.available = available;
  persistMenu();
  return item;
}

export function updateItemPrice(itemId: string, price: number): MenuItem | undefined {
  const item = menuItems.find((i) => i.id === itemId);
  if (!item) return undefined;
  item.price = price;
  persistMenu();
  return item;
}

function persistMenu(): void {
  writeFileSync(menuPath, JSON.stringify(menuItems, null, 2), "utf-8");
}
