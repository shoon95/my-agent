/** Whether this is the personal app and the address is its own server. */
export function personalEndpoint(address: string): boolean {
  const own = process.env.EXPO_PUBLIC_API_URL;
  return (
    process.env.EXPO_PUBLIC_MOA === "1" &&
    !!own &&
    address.replace(/\/$/, "") === own.replace(/\/$/, "")
  );
}
