import { SPENDING_CURRENCIES } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import { readWatchPrice, watchPriceText } from "./routine-restock-price.js";

describe("readWatchPrice", () => {
  it.each([
    ["KRW 48900", 48_900, "krw"],
    ["KRW 48,900", 48_900, "krw"],
    ["48,900원", 48_900, "krw"],
    ["₩48,900", 48_900, "krw"],
    ["KRW 48900.00", 48_900, "krw"],
    ["KRW 48,900.0원", 48_900, "krw"],
    ["KRW 48900.0000", 48_900, "krw"],
    ["KRW 48.000", 48_000, "krw"],
    ["USD 35.00", 3_500, "usd"],
    ["USD 35.5000", 3_550, "usd"],
    ["$35.50", 3_550, "usd"],
    ["1 234,56 €", 123_456, "eur"],
  ])("reads %j", (text, amount, currency) => {
    expect(readWatchPrice(text)).toEqual({ amount, currency });
  });

  it.each([
    ["nothing", undefined],
    ["an empty price", "KRW "],
    ["zero", "KRW 0"],
    ["zero with decimals", "KRW 0.00"],
    ["no currency", "48900"],
    ["a currency it does not know", "JPY 4890"],
    ["another country's dollar", "CA$20.00"],
    ["two currencies", "USD 48,900원"],
    ["a monthly payment", "월 4,075원"],
    ["a payment per month", "₩4,075/월"],
    ["a delivery fee", "배송비 3,000원"],
    ["a discount beside the price", "10% 43,200원"],
    ["the price before and after a discount", "59,000원 45,000원"],
    ["an amount off", "-5,000원"],
    ["a starting price", "48,900원부터"],
    ["a price per unit", "(10g당 500원)"],
    ["a number word", "4만원"],
    ["a fraction the currency has none of", "KRW 48.9"],
  ])("refuses %s", (_name, text) => {
    expect(readWatchPrice(text)).toBeUndefined();
  });

  it.each(SPENDING_CURRENCIES)("reads back the text it writes in %s", (currency) => {
    for (const amount of [1, 50, 2_000, 50_000, 1_234_567])
      expect(readWatchPrice(watchPriceText({ amount, currency }))).toEqual({ amount, currency });
  });
});
