const BASE = "https://webbackend.cdsc.com.np/api/meroShare";

const BASE_HEADERS: Record<string, string> = {
  Accept: "application/json, text/plain, */*",
  "Content-Type": "application/json",
  Origin: "https://meroshare.cdsc.com.np",
  Referer: "https://meroshare.cdsc.com.np/",
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
};

export interface DP {
  id: number;
  code: string;
  name: string;
}

export interface Issue {
  companyShareId: number;
  scrip: string;
  companyName: string;
  shareTypeName: string;
  shareGroupName: string;
  subGroup?: string;
  issueOpenDate?: string;
  issueCloseDate?: string;
  statusName?: string;
  action?: string;
}

export interface OwnDetail {
  name: string;
  demat: string;
  boid?: string;
  clientCode?: string;
}

export interface Bank {
  id: number;
  code: string;
  name: string;
}

export interface BankDetail {
  id: number;
  accountNumber: string;
  accountBranchId: number;
  accountTypeId: number;
  branchName?: string;
}

export interface Application {
  applicantFormId: number;
  scrip: string;
  companyName: string;
  shareTypeName?: string;
  shareGroupName?: string;
  statusName?: string;
}

export interface ApplicationReport {
  statusName?: string;
  appliedKitta?: number;
  receivedKitta?: number;
  meroshareRemark?: string;
  reasonOrRemark?: string;
}

export class MeroShareError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "MeroShareError";
    this.status = status;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function send(
  method: string,
  path: string,
  options: { body?: unknown; token?: string; retries?: number } = {},
): Promise<{ data: any; headers: Headers }> {
  const retries = options.retries ?? 2;
  for (let attempt = 0; ; attempt++) {
    let retryable = true;
    try {
      const res = await fetch(BASE + path, {
        method,
        headers: options.token ? { ...BASE_HEADERS, Authorization: options.token } : BASE_HEADERS,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: AbortSignal.timeout(30_000),
      });
      const text = await res.text();
      let data: any = null;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = text;
        }
      }
      if (res.ok) return { data, headers: res.headers };

      const msg =
        (data && typeof data === "object" && (data.message || data.errorMessage)) ||
        (typeof data === "string" && data.slice(0, 200)) ||
        res.statusText;
      retryable = res.status >= 500;
      throw new MeroShareError(`${res.status} ${msg}`, res.status);
    } catch (e) {
      if (!retryable || attempt >= retries) throw e;
      await sleep(1500 * (attempt + 1));
    }
  }
}

let dpCache: DP[] | undefined;

export async function listDPs(): Promise<DP[]> {
  dpCache ??= (await send("GET", "/capital/")).data as DP[];
  return dpCache;
}

export class MeroShare {
  private token = "";

  private async get<T>(path: string): Promise<T> {
    return (await send("GET", path, { token: this.token })).data as T;
  }

  private async post<T>(path: string, body: unknown, retries?: number): Promise<T> {
    return (await send("POST", path, { body, token: this.token, retries })).data as T;
  }

  async login(dpCode: string, username: string, password: string): Promise<void> {
    const dp = (await listDPs()).find((d) => d.code === dpCode);
    if (!dp) {
      throw new Error(`DP code ${dpCode} not found. Run "npm run dps -- <bank name>" to look it up.`);
    }
    const { data, headers } = await send("POST", "/auth/", {
      body: { clientId: dp.id, username, password },
      retries: 1,
    });
    const token = headers.get("authorization");
    if (!token) throw new Error(`Login failed: ${data?.message ?? "no token returned"}`);
    if (data?.passwordExpired || data?.changePassword) {
      throw new Error("MeroShare says the password has expired. Log in on the website and change it.");
    }
    if (data?.accountExpired) throw new Error("MeroShare account has expired. Renew it first.");
    if (data?.dematExpired) throw new Error("Demat account has expired. Renew it with your DP.");
    this.token = token;
  }

  async logout(): Promise<void> {
    if (!this.token) return;
    try {
      await send("GET", "/auth/logout/", { token: this.token, retries: 0 });
    } catch {}
    this.token = "";
  }

  ownDetail(): Promise<OwnDetail> {
    return this.get<OwnDetail>("/ownDetail/");
  }

  async openIssues(): Promise<Issue[]> {
    const data = await this.post<{ object?: Issue[] }>("/companyShare/applicableIssue/", {
      filterFieldParams: [
        { key: "companyIssue.companyISIN.script", alias: "Scrip" },
        { key: "companyIssue.companyISIN.company.name", alias: "Company Name" },
        { key: "companyIssue.assignedToClient.name", value: "", alias: "Issue Manager" },
      ],
      page: 1,
      size: 50,
      searchRoleViewConstants: "VIEW_APPLICABLE_SHARE",
      filterDateParams: [
        { key: "minIssueOpenDate", condition: "", alias: "", value: "" },
        { key: "maxIssueCloseDate", condition: "", alias: "", value: "" },
      ],
    });
    return data?.object ?? [];
  }

  issueDetail(companyShareId: number): Promise<{ minUnit?: number; maxUnit?: number }> {
    return this.get(`/active/${companyShareId}`);
  }

  async bankAccount(preferred?: string): Promise<{ bank: Bank; detail: BankDetail; note?: string }> {
    const banks = await this.get<Bank[]>("/bank/");
    if (!banks?.length) throw new Error("No bank account is linked to this MeroShare account.");

    let bank = banks[0];
    let note: string | undefined;
    if (preferred) {
      const match = banks.find((b) => b.name.toLowerCase().includes(preferred.toLowerCase()));
      if (match) bank = match;
      else note = `bank "${preferred}" not linked; using ${bank.name}`;
    }

    const raw = await this.get<BankDetail | BankDetail[]>(`/bank/${bank.id}`);
    const detail = Array.isArray(raw) ? raw[0] : raw;
    if (!detail?.accountNumber) throw new Error(`Could not read account details for ${bank.name}.`);
    return { bank, detail, note };
  }

  async apply(input: {
    own: OwnDetail;
    bank: Bank;
    detail: BankDetail;
    issue: Issue;
    kitta: number;
    crn: string;
    pin: string;
  }): Promise<string> {
    const data = await this.post<{ message?: string }>(
      "/applicantForm/share/apply",
      {
        demat: input.own.demat,
        boid: input.own.demat.slice(-8),
        accountNumber: input.detail.accountNumber,
        customerId: input.detail.id,
        accountBranchId: input.detail.accountBranchId,
        accountTypeId: input.detail.accountTypeId,
        appliedKitta: String(input.kitta),
        crnNumber: input.crn,
        transactionPIN: input.pin,
        companyShareId: String(input.issue.companyShareId),
        bankId: String(input.bank.id),
      },
      0,
    );
    return data?.message ?? "Applied";
  }

  async applications(size = 20): Promise<Application[]> {
    const data = await this.post<{ object?: Application[] }>("/applicantForm/active/search/", {
      filterFieldParams: [
        { key: "companyShare.companyIssue.companyISIN.script", alias: "Scrip" },
        { key: "companyShare.companyIssue.companyISIN.company.name", alias: "Company Name" },
      ],
      page: 1,
      size,
      searchRoleViewConstants: "VIEW_APPLICANT_FORM_COMPLETE",
      filterDateParams: [
        { key: "appliedDate", condition: "", alias: "", value: "" },
        { key: "appliedDate", condition: "", alias: "", value: "" },
      ],
    });
    return data?.object ?? [];
  }

  applicationReport(applicantFormId: number): Promise<ApplicationReport> {
    return this.get(`/applicantForm/report/detail/${applicantFormId}`);
  }
}
