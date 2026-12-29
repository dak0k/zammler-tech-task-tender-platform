export type Role = 'buyer' | 'supplier';
export type User = { id: string; name: string; role: Role };
export type SupplierAccount = Pick<User, 'id' | 'name'> & { disabled: boolean };
export type OfferDetails = { price: number; days: number; comment: string };
export type TenderStatus = 'Черновик' | 'Приём предложений' | 'Рассмотрение' | 'Не состоялся' | 'Завершён' | 'Отменён';
export type TenderBase = {
  id: string;
  title: string;
  description: string;
  quantity: string;
  conditions: string;
  criteria: string;
  cancellationReason?: string;
  deadline: number;
  status: TenderStatus;
  published: boolean;
  ended: boolean;
};
export type BuyerTender = TenderBase & {
  audience: 'buyer';
  demo: boolean;
  count: number;
  offers?: (OfferDetails & { supplier: string; name: string })[];
  decision?: { name: string; reason: string };
  history: { action: string; time: number }[];
};
export type SupplierTender = TenderBase & {
  audience: 'supplier';
  offer?: OfferDetails & { status: 'Подано' | 'Победило' | 'Не выбрано' | 'Отозвано' | 'Тендер отменён' };
};
export type TenderView = BuyerTender | SupplierTender;
