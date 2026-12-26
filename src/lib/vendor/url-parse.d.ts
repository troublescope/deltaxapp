// Constructor form of the vendored url-parse (without a query parser).
export default class ParseUrl {
  constructor(address: string, location: string | object);
  protocol: string;
  hostname: string;
  username: string;
  password: string;
  href: string;
  query: string;
}
