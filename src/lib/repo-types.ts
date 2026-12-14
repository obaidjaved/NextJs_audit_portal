// Shapes shared by both backend implementations (repo.postgres.ts and
// repo.wordpress.ts) so the rest of the app is written against one contract
// regardless of which one is active. See repo.ts for the switch.

export class RepoError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = "RepoError";
  }
}

export type Category = "ELECTRICAL" | "PLUMBING" | "HVAC" | "SAFETY" | "GENERAL";
export type Priority = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
export type ActionStatus = "OPEN" | "IN_PROGRESS" | "RESOLVED";
export type Frequency = "WEEKLY" | "BIWEEKLY" | "MONTHLY" | "QUARTERLY";
export type RequestStatus = "PENDING" | "APPROVED" | "REJECTED";
export type AppRole = "ADMIN" | "INSPECTOR";

export interface User {
  id: string;
  name: string;
  email: string;
  role: AppRole;
  active: boolean;
  auditCount: number;
}

export type PaymentMethod = "PayPal" | "Bank Transfer";

// One payment received from a customer (the deposit when a lead is converted, the final instalment, …).
export interface PaymentRecord {
  id: string;
  amount: number;
  method: PaymentMethod;
  date: string; // YYYY-MM-DD — when it was paid
  transactionId: string;
  proofs: string[]; // transfer screenshots / invoices
  recordedAt: string; // ISO — when it was entered here
}

export interface Customer {
  id: string;
  name: string;
  site: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  contact: string | null;
  email: string | null;
  phone: string | null;
  createdAt: Date;
  // Operations tracking (customers dashboard)
  services: string[];
  serviceDate: string | null; // YYYY-MM-DD — when the service is required
  assignedAuditorId: string | null;
  assignedAuditorName: string | null;
  assignedAt: Date | null; // when it was assigned to the auditor
  paymentStatus: string;
  projectValue: number | null;
  progressStatus: string;
  paymentProofs: string[]; // transfer screenshots / invoices (URLs or data URLs)
  payments: PaymentRecord[];
  amountPaid: number;
}
// The contact details of a customer, as embedded in an audit.
export type CustomerBrief = Pick<Customer, "id" | "name" | "site" | "city" | "state" | "zip" | "contact" | "email" | "phone" | "createdAt">;
// assignedAt / assignedAuditorName are filled in by the backend.
export type CustomerInput = Partial<Omit<Customer, "id" | "createdAt" | "assignedAuditorName" | "assignedAt">> & { name: string };

export interface Template {
  id: string;
  name: string;
  category: Category;
  fields: unknown;
  approvalRequired: boolean;
  reportStyle: "MODERN" | "CLASSIC";
  reportAccentColor: string | null;
  reportLogo: string | null;
  createdAt: Date;
  updatedAt: Date;
}
export type TemplateInput = Omit<Template, "id" | "createdAt" | "updatedAt" | "reportAccentColor" | "reportLogo"> & {
  reportAccentColor?: string | null;
  reportLogo?: string | null;
};

export interface Audit {
  id: string;
  docNumber: string;
  templateId: string;
  customerId: string;
  inspectorId: string | null;
  title: string;
  score: number | null;
  criticalFail: boolean;
  draft: boolean;
  pendingApproval: boolean;
  needsCorrection: boolean;
  readyToSubmit: boolean;
  correctionNote: string;
  reportSent: boolean;
  date: Date;
  responses: unknown;
  notes: string;
  photos: unknown;
  signature: string | null;
  shareToken: string | null;
  createdAt: Date;
  updatedAt: Date;
  customer: CustomerBrief;
  template: Template;
  inspector: { id: string; name: string } | null;
}

export interface AuditWriteInput {
  docNumber: string;
  templateId: string;
  customerId: string;
  title: string;
  score: number | null;
  criticalFail: boolean;
  draft: boolean;
  pendingApproval: boolean;
  needsCorrection?: boolean;
  readyToSubmit?: boolean;
  correctionNote?: string;
  reportSent?: boolean;
  date?: string;
  /** Leave the inspector empty (used by the Mitti import, whose inspector is not a portal user). */
  noInspector?: boolean;
  responses: unknown;
  notes: string;
  photos: unknown;
  signature: string | null;
}

export interface AuditEvent {
  id: string;
  auditId: string;
  userId: string | null;
  userName: string | null;
  message: string;
  createdAt: Date;
}

export interface CorrectiveAction {
  id: string;
  title: string;
  description: string;
  priority: Priority;
  status: ActionStatus;
  dueDate: string | null;
  findingLabel: string | null;
  auditId: string | null;
  customerId: string;
  assigneeId: string | null;
  createdById: string | null;
  resolvedAt: Date | null;
  createdAt: Date;
  customerName: string;
  auditDoc: string | null;
  assigneeName: string | null;
}
export interface ActionInput {
  title: string;
  description?: string;
  priority?: Priority;
  dueDate?: string | null;
  findingLabel?: string | null;
  auditId?: string | null;
  customerId: string;
  assigneeId?: string | null;
}

export interface CustomerRequest {
  id: string;
  firstName: string;
  lastName: string;
  companyName: string;
  title: string | null;
  street: string;
  street2: string | null;
  city: string;
  state: string;
  zip: string;
  phone: string;
  email: string;
  services: string[];
  trainings: string[];
  dateNeeded: string;
  additionalInfo: string;
  status: RequestStatus;
  reviewedById: string | null;
  reviewedByName: string | null;
  reviewedAt: Date | null;
  reviewNote: string | null;
  customerId: string | null;
  createdAt: Date;
  // Lead management (leads dashboard)
  leadStatus: string;
  paymentStatus: string;
  budgetQuote: number | null;
  amountPaid: number;
  paymentProofs: string[];
  payments: PaymentRecord[];
}
// What staff can change on a lead from the dashboard.
export interface LeadPatch {
  payments?: PaymentRecord[];
  paymentProofs?: string[];
  services?: string[];
  leadStatus?: string;
  paymentStatus?: string;
  budgetQuote?: number | null;
  amountPaid?: number;
  dateNeeded?: string;
}
export interface RequestInput {
  firstName: string;
  lastName: string;
  companyName: string;
  title?: string | null;
  street: string;
  street2?: string | null;
  city: string;
  state: string;
  zip: string;
  phone: string;
  email: string;
  services: string[];
  trainings: string[];
  dateNeeded: string;
  additionalInfo?: string;
}

export interface Schedule {
  id: string;
  title: string;
  templateId: string;
  customerId: string;
  frequency: Frequency;
  startDate: string;
  active: boolean;
  createdAt: Date;
  templateName: string;
  customerName: string;
}

export interface EmailTemplate {
  id: string;
  name: string;
  subject: string;
  body: string;
  attachReport: boolean; // attach the audit report PDF when sending
  createdAt: Date;
  updatedAt: Date;
}
export type EmailTemplateInput = Pick<EmailTemplate, "name" | "subject" | "body" | "attachReport">;

export interface MailMessage {
  to: string;
  subject: string;
  body: string; // plain text
  attachments?: { filename: string; contentType: string; contentBase64: string }[];
}

export interface Backend {
  users: {
    get(id: string): Promise<User | null>;
    list(): Promise<User[]>;
    create(data: { name: string; email: string; password: string; role: AppRole }): Promise<void>;
    patch(id: string, data: { role?: AppRole; active?: boolean; password?: string }): Promise<void>;
  };
  customers: {
    list(): Promise<Customer[]>;
    get(id: string): Promise<Customer | null>;
    create(data: CustomerInput): Promise<Customer>;
    update(id: string, data: Partial<CustomerInput>): Promise<Customer>;
    remove(id: string): Promise<void>;
  };
  templates: {
    list(): Promise<Template[]>;
    get(id: string): Promise<Template | null>;
    create(data: TemplateInput): Promise<Template>;
    update(id: string, data: TemplateInput): Promise<Template>;
    remove(id: string): Promise<void>;
  };
  audits: {
    // excludeDocPrefix: leave out audits whose document number starts with this (the imported MIT- inspections, whose answers
    // are plain text and would only make a list that needs the answers slow).
    list(opts?: { customerId?: string; q?: string; noResponses?: boolean; excludeDocPrefix?: string }): Promise<Audit[]>;
    get(id: string): Promise<Audit | null>;
    getByToken(token: string): Promise<Audit | null>;
    create(data: AuditWriteInput): Promise<Audit>;
    update(id: string, data: Partial<AuditWriteInput>): Promise<Audit>;
    setShare(id: string, enabled: boolean): Promise<{ shareToken: string | null }>;
    remove(id: string): Promise<void>;
    events(id: string): Promise<AuditEvent[]>;
    addEvent(id: string, message: string): Promise<void>;
    nextDocSeq(category: Category): Promise<number>;
  };
  actions: {
    list(opts?: { customerId?: string; auditId?: string }): Promise<CorrectiveAction[]>;
    create(data: ActionInput): Promise<CorrectiveAction>;
    createMany(items: ActionInput[]): Promise<{ created: number }>;
    patch(id: string, data: { status?: ActionStatus; assigneeId?: string | null }): Promise<CorrectiveAction>;
    remove(id: string): Promise<{ auditId: string | null }>;
  };
  requests: {
    list(): Promise<CustomerRequest[]>;
    pendingCount(): Promise<number>;
    // `manual` = added by staff, so the backend accepts sparser details than the public form.
    create(data: RequestInput, opts?: { manual?: boolean }): Promise<CustomerRequest>;
    update(id: string, patch: LeadPatch): Promise<void>;
    approve(id: string): Promise<{ customerId: string | null }>;
    reject(id: string, note?: string): Promise<void>;
    /** Removes a lead for good. Refused (409) once it has been converted into a customer. */
    remove(id: string): Promise<void>;
  };
  emailTemplates: {
    list(): Promise<EmailTemplate[]>;
    create(data: EmailTemplateInput): Promise<EmailTemplate>;
    update(id: string, data: EmailTemplateInput): Promise<EmailTemplate>;
    remove(id: string): Promise<void>;
  };
  mail: {
    send(message: MailMessage): Promise<void>;
  };
  schedules: {
    list(): Promise<Schedule[]>;
    create(data: { title: string; templateId: string; customerId: string; frequency: Frequency; startDate: string; active?: boolean }): Promise<Schedule>;
    setActive(id: string, active: boolean): Promise<void>;
    remove(id: string): Promise<void>;
  };
}
