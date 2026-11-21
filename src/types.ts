export interface MenuItem {
  id: string;
  name: string;
  description: string;
  price: number;
  category: string;
  modifications: string[];
  available: boolean;
}

export interface CartItem {
  itemId: string;
  name: string;
  price: number;
  quantity: number;
  modifications: string[];
}

export interface Session {
  cart: CartItem[];
  customerName?: string;
  messages: Array<{ role: "user" | "assistant" | "tool"; content: unknown }>;
  lastActivity: number;
}

export interface Order {
  id: string;
  items: CartItem[];
  total: number;
  type: "pickup" | "delivery";
  customerName: string;
  deliveryAddress?: string;
  createdAt: string;
  estimatedMinutes: number;
}
