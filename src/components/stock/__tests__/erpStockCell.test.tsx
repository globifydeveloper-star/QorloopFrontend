// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ErpStockCell, erpStockShown } from '../StockCell';

afterEach(cleanup);

describe('ERP stock as the ERP reported it', () => {
  it('a negative ERP stock is shown (e.g. -256) in place of the stored 0, marked in words', () => {
    render(<ErpStockCell erpStock={0} erpNegativeStock={-256} />);
    expect(screen.getByTestId('erp-stock').textContent).toBe('-256');
    expect(screen.getByTestId('erp-stock-mark').textContent).toContain('Below 0 in ERP');
  });

  it('0 or more, or an older backend without the field: the stock as it is, no mark', () => {
    render(<ErpStockCell erpStock={12} erpNegativeStock={null} />);
    expect(screen.getByTestId('erp-stock').textContent).toBe('12');
    expect(screen.queryByTestId('erp-stock-mark')).toBeNull();
    cleanup();
    render(<ErpStockCell erpStock={0} />);
    expect(screen.getByTestId('erp-stock').textContent).toBe('0');
    expect(screen.queryByTestId('erp-stock-mark')).toBeNull();
  });

  it('the export uses the same value', () => {
    expect(erpStockShown({ erpStock: 0, erpNegativeStock: -256 })).toBe(-256);
    expect(erpStockShown({ erpStock: 7, erpNegativeStock: null })).toBe(7);
    expect(erpStockShown({ erpStock: 7 })).toBe(7);
  });
});
