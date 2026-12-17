export interface TokenProvider {
  /** Gecerli token'i dondurur; gerekirse yeniden okur/Login olur. */
  getToken(): Promise<string>;
  /** 401 alindiginda cache'i temizler. */
  invalidate(): void;
}
