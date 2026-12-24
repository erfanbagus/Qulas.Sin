export type ItemType = 'component' | 'bundle' | 'flow' | 'flow_bundle' | 'theme' | 'plugin';
export type PricingType = 'free' | 'paid';
export type Currency = 'IDR' | 'USD';

export interface UserProfile {
  uid: string;
  displayName: string;
  email: string;
  photoURL?: string;
  bio?: string;
  provider: 'google' | 'password';
}

export interface TourStep {
  id: string;
  action: string;
  title?: string;
  narration?: string;
  nodeRef?: string;
  targetNodeId?: string;
  sourceRef?: string;
  sourcePort?: string;
  targetRef?: string;
  targetPort?: string;
  componentId?: string;
  x?: number;
  y?: number;
  metaSummary?: string;
}

export interface ComponentTour {
  title: string;
  language: 'id-ID' | 'en-US' | string;
  description?: string;
  steps: TourStep[];
}

export interface ExportedComponent {
  id: string;
  name: string;
  group?: string;
  isSystem?: boolean;
  icon: string;
  template: string;
  style: string;
  ports: Array<{
    x: number;
    y: number;
    type: string;
    portId: string;
    className?: string;
  }>;
  state: Record<string, any>;
  script: Record<string, string>;
  tour?: ComponentTour | null;
}

export interface ExportedFlowBundle {
  title: string;
  flow: any[];
  components: ExportedComponent[];
  nodeCount: number;
  componentCount: number;
  hasTour: boolean;
  tour?: ComponentTour | null;
}

export interface MarketplaceTheme {
  id: string;
  name: string;
  description?: string;
  light: Record<string, string>;
  dark: Record<string, string>;
}

export interface MarketplacePlugin {
  id: string;
  name: string;
  type: 'init' | 'call' | string;
  code: string;
  description?: string;
}

export interface MarketplacePayload {
  component?: ExportedComponent;
  components?: ExportedComponent[];
  flow?: any[];
  tour?: ComponentTour | null;
  theme?: MarketplaceTheme;
  plugin?: MarketplacePlugin;
}

export interface MarketplaceItem {
  id: string;
  ownerId: string;
  authorName: string;
  authorPhoto?: string;
  itemType: ItemType;
  title: string;
  description: string;
  category: string;
  tags?: string[];
  pricingType: PricingType;
  price: number;
  currency: Currency;
  previewIcon?: string;
  nodeCount: number;
  componentCount: number;
  hasTour: boolean;
  payload: MarketplacePayload;
  downloads: number;
  likes: number;
  published: boolean;
  createdAt?: any;
  updatedAt?: any;
}

export interface UserAcquisition {
  itemId: string;
  buyerId: string;
  ownerId: string;
  title: string;
  itemType: ItemType;
  pricingType: PricingType;
  pricePaid: number;
  currency: Currency;
  acquiredAt?: any;
}

export interface QulasExportSnapshot {
  components: ExportedComponent[];
  flowOnly: ExportedFlowBundle;
  flowBundle: ExportedFlowBundle;
  plugins?: MarketplacePlugin[];
  themes?: MarketplaceTheme[];
}
